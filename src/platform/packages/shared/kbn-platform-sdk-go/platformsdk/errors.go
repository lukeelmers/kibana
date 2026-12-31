/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

package platformsdk

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// Code is an error code of the ErrorEnvelope. Behaviour switches on the code, never on the message.
type Code string

const (
	CodeBadRequest    Code = "bad_request"
	CodeUnauthorized  Code = "unauthorized"
	CodeForbidden     Code = "forbidden"
	CodeNotFound      Code = "not_found"
	CodeNotAvailable  Code = "not_available"
	CodeScopeClosed   Code = "scope_closed"
	CodeAborted       Code = "aborted"
	CodeTimeout       Code = "timeout"
	CodeIncompatible  Code = "incompatible"
	CodeUnavailable   Code = "unavailable"
	CodeUpstreamError Code = "upstream_error"
	CodeRateLimited   Code = "rate_limited"
	CodeInternalError Code = "internal_error"
)

// statusByCode is the status table of host.openapi.yaml.
var statusByCode = map[Code]int{
	CodeBadRequest:    400,
	CodeUnauthorized:  401,
	CodeForbidden:     403,
	CodeNotFound:      404,
	CodeNotAvailable:  403,
	CodeScopeClosed:   410,
	CodeAborted:       499,
	CodeTimeout:       504,
	CodeIncompatible:  503,
	CodeUnavailable:   503,
	CodeUpstreamError: 502,
	CodeRateLimited:   429,
	CodeInternalError: 500,
}

// StatusOf returns the HTTP status for a code. Unknown codes are internal_error.
func StatusOf(code Code) int {
	if status, ok := statusByCode[code]; ok {
		return status
	}
	return http.StatusInternalServerError
}

// Error is an SDK error in either direction, rendered as an ErrorEnvelope.
type Error struct {
	Code       Code           `json:"code"`
	Message    string         `json:"message"`
	StatusCode int            `json:"statusCode,omitempty"`
	Details    map[string]any `json:"details,omitempty"`
	Stack      string         `json:"stack,omitempty"`
	// RetryAfter is set for rate_limited (from `retry-after` or `details.retryAfterMs`).
	RetryAfter time.Duration `json:"-"`
}

func (e *Error) Error() string {
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

// Retryable reports whether the spec allows retrying the call (while the scope is open):
// unavailable, upstream_error and rate_limited (after RetryAfter).
func (e *Error) Retryable() bool {
	return e.Code == CodeUnavailable || e.Code == CodeUpstreamError || e.Code == CodeRateLimited
}

// NewError builds an error whose status follows the status table.
func NewError(code Code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...), StatusCode: StatusOf(code)}
}

// IsCode reports whether err is an SDK error with the given code.
func IsCode(err error, code Code) bool {
	var sdkErr *Error
	return errors.As(err, &sdkErr) && sdkErr.Code == code
}

type errorEnvelope struct {
	Error *Error `json:"error"`
}

// decodeErrorEnvelope reads a non-2xx body. Anything that is not a valid envelope, and any unknown
// code, becomes internal_error, as the spec requires.
func decodeErrorEnvelope(res *http.Response, body []byte) *Error {
	status := res.StatusCode
	var envelope errorEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil || envelope.Error == nil || envelope.Error.Code == "" {
		return &Error{
			Code:       CodeInternalError,
			Message:    fmt.Sprintf("host answered %d without an error envelope", status),
			StatusCode: status,
		}
	}
	e := envelope.Error
	if _, known := statusByCode[e.Code]; !known {
		e.Message = fmt.Sprintf("unknown error code %q: %s", e.Code, e.Message)
		e.Code = CodeInternalError
	}
	if e.StatusCode == 0 {
		e.StatusCode = status
	}
	if e.Code == CodeRateLimited {
		if ms, ok := e.Details["retryAfterMs"].(float64); ok && ms > 0 {
			e.RetryAfter = time.Duration(ms) * time.Millisecond
		} else if s, err := strconv.Atoi(res.Header.Get("retry-after")); err == nil && s > 0 {
			e.RetryAfter = time.Duration(s) * time.Second
		}
	}
	return e
}

func writeError(w http.ResponseWriter, sdkErr *Error) {
	if sdkErr.StatusCode == 0 {
		sdkErr.StatusCode = StatusOf(sdkErr.Code)
	}
	writeJSON(w, sdkErr.StatusCode, errorEnvelope{Error: sdkErr})
}
