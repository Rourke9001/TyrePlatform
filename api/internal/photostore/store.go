package photostore

import "errors"

var ErrNotFound = errors.New("photostore: no blob under that name")
