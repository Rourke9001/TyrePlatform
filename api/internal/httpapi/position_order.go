package httpapi

import (
	"fmt"
	"strings"
)

func byPosition(row string) string {
	code := row + ".position_code"
	return code + " IS NULL, " + row + ".is_spare, length(" + code + "), " + code
}

func byFleetNumber(column string) string {
	const digits = 20
	padded := `regexp_replace(` + column + `, '(\d+)', '` + strings.Repeat("0", digits) + `\1', 'g')`
	lastDigits := fmt.Sprintf(`'\d*(\d{%d})'`, digits)
	return `regexp_replace(` + padded + `, ` + lastDigits + `, '\1', 'g'), ` + column
}
