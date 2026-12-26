package photostore

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/Azure/azure-sdk-for-go/sdk/azcore/policy"
	"github.com/stretchr/testify/require"
)

type fakeCredential struct{}

func (fakeCredential) GetToken(context.Context, policy.TokenRequestOptions) (azcore.AccessToken, error) {
	return azcore.AccessToken{Token: "fake", ExpiresOn: time.Now().Add(time.Hour)}, nil
}

func testStore(t *testing.T, h http.HandlerFunc) *Azure {
	t.Helper()
	srv := httptest.NewTLSServer(h)
	t.Cleanup(srv.Close)
	az, err := newAzure(srv.URL+"/photos", fakeCredential{}, srv.Client())
	require.NoError(t, err)
	return az
}

func refuse(w http.ResponseWriter, status int, code string) {
	w.Header().Set("x-ms-error-code", code)
	w.WriteHeader(status)
}

func TestAzurePutIfAbsentAsksTheStoreNotToOverwrite(t *testing.T) {
	var got *http.Request
	var body []byte
	az := testStore(t, func(w http.ResponseWriter, r *http.Request) {
		got = r.Clone(context.Background())
		body, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusCreated)
	})
	already, size, err := az.PutIfAbsent(context.Background(), "a/b/c.jpg", []byte{0xFF, 0xD8, 0xFF, 1})
	require.NoError(t, err)
	require.False(t, already)
	require.Equal(t, int64(4), size)
	require.Equal(t, http.MethodPut, got.Method)
	require.Equal(t, "/photos/a/b/c.jpg", got.URL.Path)
	require.Equal(t, "*", got.Header.Get("If-None-Match"))
	require.Equal(t, "BlockBlob", got.Header.Get("x-ms-blob-type"))
	require.Equal(t, "image/jpeg", got.Header.Get("x-ms-blob-content-type"))
	require.Equal(t, "Bearer fake", got.Header.Get("Authorization"))
	require.Equal(t, []byte{0xFF, 0xD8, 0xFF, 1}, body)
}

func TestAzurePutIfAbsentReadsAnExistingBlobAsAlreadyThere(t *testing.T) {
	for _, tc := range []struct {
		status int
		code   string
	}{
		{http.StatusConflict, "BlobAlreadyExists"},
		{http.StatusPreconditionFailed, "ConditionNotMet"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			az := testStore(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.Method {
				case http.MethodPut:
					refuse(w, tc.status, tc.code)
				case http.MethodHead:
					w.Header().Set("Content-Length", "7")
					w.WriteHeader(http.StatusOK)
				default:
					t.Errorf("unexpected %s", r.Method)
				}
			})
			already, size, err := az.PutIfAbsent(context.Background(), "a/b/c.jpg", []byte{1, 2, 3})
			require.NoError(t, err)
			require.True(t, already)
			require.Equal(t, int64(7), size)
		})
	}
}

func TestAzureGetStreams(t *testing.T) {
	az := testStore(t, func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, http.MethodGet, r.Method)
		require.Equal(t, "/photos/a/b/c.jpg", r.URL.Path)
		w.Header().Set("Content-Length", "3")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte{9, 8, 7})
	})
	rc, size, err := az.Get(context.Background(), "a/b/c.jpg")
	require.NoError(t, err)
	defer rc.Close()
	b, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.Equal(t, []byte{9, 8, 7}, b)
	require.Equal(t, int64(3), size)
}

func TestAzureGetWithNoLengthReportsUnknown(t *testing.T) {
	az := testStore(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte{9, 8, 7})
		w.(http.Flusher).Flush()
	})
	rc, size, err := az.Get(context.Background(), "a/b/c.jpg")
	require.NoError(t, err)
	defer rc.Close()
	b, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.Equal(t, []byte{9, 8, 7}, b)
	require.Equal(t, UnknownLength, size)
}

func TestAzureGetOfAMissingBlob(t *testing.T) {
	az := testStore(t, func(w http.ResponseWriter, _ *http.Request) {
		refuse(w, http.StatusNotFound, "BlobNotFound")
	})
	_, _, err := az.Get(context.Background(), "a/b/c.jpg")
	require.True(t, errors.Is(err, ErrBytesMissing), "got %v", err)
}

func TestAzureProbe(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  int
		code    string
		healthy bool
	}{
		{"the blob is not there", http.StatusNotFound, "BlobNotFound", true},
		{"the container is not there", http.StatusNotFound, "ContainerNotFound", false},
		{"a 404 with no code", http.StatusNotFound, "", false},
		{"the role is missing", http.StatusForbidden, "AuthorizationPermissionMismatch", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			az := testStore(t, func(w http.ResponseWriter, r *http.Request) {
				require.Equal(t, http.MethodHead, r.Method)
				refuse(w, tc.status, tc.code)
			})
			err := az.Probe(context.Background())
			if tc.healthy {
				require.NoError(t, err)
				return
			}
			var refused *azcore.ResponseError
			require.ErrorAs(t, err, &refused)
			require.Equal(t, tc.status, refused.StatusCode)
			require.Equal(t, tc.code, refused.ErrorCode)
		})
	}
	t.Run("a blob that nobody wrote", func(t *testing.T) {
		az := testStore(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
		require.Error(t, az.Probe(context.Background()))
	})
	t.Run("unreachable", func(t *testing.T) {
		srv := httptest.NewTLSServer(http.NotFoundHandler())
		client := srv.Client()
		srv.Close()
		az, err := newAzure(srv.URL+"/photos", fakeCredential{}, client)
		require.NoError(t, err)
		require.Error(t, az.Probe(context.Background()))
	})
}

func TestAzureTriesOnce(t *testing.T) {
	for _, status := range []int{http.StatusInternalServerError, http.StatusServiceUnavailable} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var calls atomic.Int32
			az := testStore(t, func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				refuse(w, status, "ServerBusy")
			})
			_, _, err := az.PutIfAbsent(context.Background(), "a/b/c.jpg", []byte{1})
			require.Error(t, err)
			require.Equal(t, int32(1), calls.Load())
		})
	}
}
