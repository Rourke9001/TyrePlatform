package photostore

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/Azure/azure-sdk-for-go/sdk/azcore/policy"
	"github.com/Azure/azure-sdk-for-go/sdk/azcore/streaming"
	"github.com/Azure/azure-sdk-for-go/sdk/azcore/to"
	"github.com/Azure/azure-sdk-for-go/sdk/azidentity"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/blob"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/bloberror"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/blockblob"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/container"
	"github.com/google/uuid"
)

type Azure struct {
	c *container.Client
}

func NewAzure(containerURL, clientID string) (*Azure, error) {
	cred, err := azidentity.NewManagedIdentityCredential(&azidentity.ManagedIdentityCredentialOptions{
		ID: azidentity.ClientID(clientID),
	})
	if err != nil {
		return nil, fmt.Errorf("photo store credential: %w", err)
	}
	return newAzure(containerURL, cred, nil)
}

func newAzure(containerURL string, cred azcore.TokenCredential, transport policy.Transporter) (*Azure, error) {
	opts := &container.ClientOptions{}
	opts.Retry = policy.RetryOptions{MaxRetries: -1}
	if transport != nil {
		opts.Transport = transport
	}
	c, err := container.NewClient(containerURL, cred, opts)
	if err != nil {
		return nil, fmt.Errorf("photo store client: %w", err)
	}
	return &Azure{c: c}, nil
}

func (a *Azure) Put(ctx context.Context, name string, body []byte) (bool, int64, error) {
	bb := a.c.NewBlockBlobClient(name)
	_, err := bb.Upload(ctx, streaming.NopCloser(bytes.NewReader(body)), &blockblob.UploadOptions{
		HTTPHeaders: &blob.HTTPHeaders{BlobContentType: to.Ptr("image/jpeg")},
		AccessConditions: &blob.AccessConditions{
			ModifiedAccessConditions: &blob.ModifiedAccessConditions{IfNoneMatch: to.Ptr(azcore.ETagAny)},
		},
	})
	if err == nil {
		return false, int64(len(body)), nil
	}
	if !bloberror.HasCode(err, bloberror.BlobAlreadyExists, bloberror.ConditionNotMet) {
		return false, 0, fmt.Errorf("writing photograph %s: %w", name, err)
	}
	props, err := bb.GetProperties(ctx, nil)
	if err != nil {
		return false, 0, fmt.Errorf("reading the length of photograph %s: %w", name, err)
	}
	if props.ContentLength == nil {
		return false, 0, fmt.Errorf("photograph %s has no length", name)
	}
	return true, *props.ContentLength, nil
}

func (a *Azure) Get(ctx context.Context, name string) (io.ReadCloser, int64, error) {
	resp, err := a.c.NewBlobClient(name).DownloadStream(ctx, nil)
	if bloberror.HasCode(err, bloberror.BlobNotFound) {
		return nil, 0, fmt.Errorf("photograph %s: %w", name, ErrNotFound)
	}
	if err != nil {
		return nil, 0, fmt.Errorf("reading photograph %s: %w", name, err)
	}
	size := int64(-1)
	if resp.ContentLength != nil {
		size = *resp.ContentLength
	}
	return resp.Body, size, nil
}

func (a *Azure) Probe(ctx context.Context) (int, string, error) {
	_, err := a.c.NewBlobClient("probe/"+uuid.NewString()).GetProperties(ctx, nil)
	if err == nil {
		return http.StatusOK, "", nil
	}
	var re *azcore.ResponseError
	if errors.As(err, &re) {
		return re.StatusCode, re.ErrorCode, nil
	}
	return 0, "", err
}
