// Package photostore keeps photographs' bytes. A row in app.photo, read under
// row-level security, is the only way to a name here (ADR-0026), so a store
// takes names and never decides one.
package photostore

import "errors"

// ErrNotFound is a name the store holds no bytes for. To a reader it means
// evidence is missing, never "no such photograph" (TYRE-152, spec D5).
var ErrNotFound = errors.New("photostore: no blob under that name")
