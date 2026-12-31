/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

package platformsdk

// Response helpers, like core's response factory. Kibana renders a status of 400 or more as
// { statusCode, error, message, attributes? }.

// JSON answers status with a JSON body.
func JSON(status int, body any) *Response { return &Response{StatusCode: status, Body: body} }

// OK answers 200 with a JSON body.
func OK(body any) *Response { return JSON(200, body) }

// ErrorBody is the body of an error response.
type ErrorBody struct {
	Message    string `json:"message"`
	Attributes any    `json:"attributes,omitempty"`
}

// ErrorResponse answers an error status with { message, attributes? }.
func ErrorResponse(status int, message string, attributes any) *Response {
	return JSON(status, ErrorBody{Message: message, Attributes: attributes})
}

// BadRequest answers 400 (e.g. a business rule the route schema cannot express).
func BadRequest(message string) *Response { return ErrorResponse(400, message, nil) }

// Forbidden answers 403.
func Forbidden(message string) *Response { return ErrorResponse(403, message, nil) }

// NotFound answers 404.
func NotFound(message string) *Response { return ErrorResponse(404, message, nil) }

// Conflict answers 409.
func Conflict(message string) *Response { return ErrorResponse(409, message, nil) }
