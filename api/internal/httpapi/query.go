package httpapi

import (
	"errors"
	"net/url"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

func dateParam(q url.Values, name string) (*string, error) {
	raw := strings.TrimSpace(q.Get(name))
	if raw == "" {
		return nil, nil
	}
	if !isISODate(raw) {
		return nil, invalid(name, "must be a date as YYYY-MM-DD")
	}
	return &raw, nil
}

func uuidParam(q url.Values, name string) (*uuid.UUID, error) {
	raw := strings.TrimSpace(q.Get(name))
	if raw == "" {
		return nil, nil
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return nil, invalid(name, "must be a uuid")
	}
	return &id, nil
}

func positiveIntParam(q url.Values, name string) (*int, error) {
	raw := strings.TrimSpace(q.Get(name))
	if raw == "" {
		return nil, nil
	}
	n, err := strconv.ParseInt(raw, 10, 32)
	switch {
	case errors.Is(err, strconv.ErrRange) && n > 0:
		return nil, invalid(name, "must be a whole number of at most 2147483647")
	case err != nil || n < 1:
		return nil, invalid(name, "must be a whole number of at least 1")
	}
	count := int(n)
	return &count, nil
}

func oneOfParam(q url.Values, name string, allowed ...string) (*string, error) {
	raw := strings.TrimSpace(q.Get(name))
	if raw == "" {
		return nil, nil
	}
	for _, a := range allowed {
		if raw == a {
			return &raw, nil
		}
	}
	return nil, invalid(name, "must be one of "+strings.Join(allowed, ", "))
}

func boolParam(q url.Values, name string) (bool, error) {
	raw, err := oneOfParam(q, name, "true", "false")
	return raw != nil && *raw == "true", err
}
