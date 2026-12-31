/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package platformsdk

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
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
}

func (e *Error) Error() string {
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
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
func decodeErrorEnvelope(status int, body []byte) *Error {
	var envelope errorEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil || envelope.Error == nil || envelope.Error.Code == "" {
		return &Error{
			Code:       CodeInternalError,
			Message:    fmt.Sprintf("host answered %d without an error envelope", status),
			StatusCode: status,
		}
	}
	if _, known := statusByCode[envelope.Error.Code]; !known {
		envelope.Error.Message = fmt.Sprintf("unknown error code %q: %s", envelope.Error.Code, envelope.Error.Message)
		envelope.Error.Code = CodeInternalError
	}
	if envelope.Error.StatusCode == 0 {
		envelope.Error.StatusCode = status
	}
	return envelope.Error
}

func writeError(w http.ResponseWriter, sdkErr *Error) {
	if sdkErr.StatusCode == 0 {
		sdkErr.StatusCode = StatusOf(sdkErr.Code)
	}
	writeJSON(w, sdkErr.StatusCode, errorEnvelope{Error: sdkErr})
}
