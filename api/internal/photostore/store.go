package photostore

import "errors"

// A stored photograph has a row and no blob under its name.
var ErrBytesMissing = errors.New("photostore: no blob under that name")

const UnknownLength int64 = -1
