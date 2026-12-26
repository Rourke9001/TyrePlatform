package httpapi

import "time"

func SetEvaluateSQL(sql string) (restore func()) {
	prev := evaluateSQL
	evaluateSQL = sql
	return func() { evaluateSQL = prev }
}

var RunExceptionPassLoggingFailure = runExceptionPassLoggingFailure

const EvaluateDeadline = evaluateDeadline

func SetRequestBound(d time.Duration) (restore func()) {
	prev := requestBound
	requestBound = d
	return func() { requestBound = prev }
}

func SetPhotoTxBound(d time.Duration) (restore func()) {
	prev := photoTxBound
	photoTxBound = d
	return func() { photoTxBound = prev }
}

const (
	MaxWriteBytes  = maxWriteBytes
	MaxSubmitBytes = maxSubmitBytes

	AddressSubmitsPerMinute = addressSubmitsPerMinute
)
