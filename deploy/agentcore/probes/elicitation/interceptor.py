"""REQUEST and RESPONSE interceptor for the throwaway elicitation probe."""

from __future__ import annotations

import json
import logging
from typing import Any


LOGGER = logging.getLogger()
LOGGER.setLevel(logging.INFO)


def _safe_number(value: Any) -> int | float | None:
    return value if type(value) in {int, float} else None


def _tool_case(body: dict[str, Any]) -> str:
    params = body.get("params")
    name = params.get("name") if isinstance(params, dict) else None
    if not isinstance(name, str):
        return "unknown"
    suffix = name.rsplit("___", 1)[-1]
    return suffix if suffix in {"normal", "consent", "refused"} else "unknown"


def _log_shape(payload: dict[str, Any]) -> None:
    LOGGER.info("PROBE %s", json.dumps(payload, separators=(",", ":")))


def handler(event: dict[str, Any], _context: Any) -> dict[str, Any]:
    mcp = event.get("mcp") if isinstance(event.get("mcp"), dict) else {}
    gateway_request = mcp.get("gatewayRequest") if isinstance(mcp.get("gatewayRequest"), dict) else {}
    request_body = gateway_request.get("body") if isinstance(gateway_request.get("body"), dict) else {}
    request_id = request_body.get("id")
    recorded_id = _safe_number(request_id)
    case = _tool_case(request_body)
    gateway_response = mcp.get("gatewayResponse")

    if not isinstance(gateway_response, dict):
        refused = case == "refused"
        _log_shape({"point": "REQUEST", "id": recorded_id, "case": case, "refused": refused})
        if refused:
            return {
                "interceptorOutputVersion": "1.0",
                "mcp": {"transformedGatewayResponse": {
                    "statusCode": 200,
                    "body": {
                        "jsonrpc": "2.0",
                        "id": request_id,
                        "error": {"code": -32001, "message": "Refused by the request-side probe."},
                    },
                }},
            }
        return {
            "interceptorOutputVersion": "1.0",
            "mcp": {"transformedGatewayRequest": {"body": request_body}},
        }

    response_body = gateway_response.get("body") if isinstance(gateway_response.get("body"), dict) else {}
    error = response_body.get("error") if isinstance(response_body.get("error"), dict) else None
    response_code = _safe_number(error.get("code")) if error is not None else None
    data = error.get("data") if error is not None and isinstance(error.get("data"), dict) else {}
    elicitations = data.get("elicitations") if isinstance(data.get("elicitations"), list) else []
    has_url = any(
        isinstance(item, dict) and isinstance(item.get("url"), str) and bool(item.get("url"))
        for item in elicitations
    )
    result = response_body.get("result") if isinstance(response_body.get("result"), dict) else {}
    is_error = result.get("isError") is True
    _log_shape({
        "point": "RESPONSE",
        "id": recorded_id,
        "case": case,
        "response_kind": "error" if error is not None else "result",
        "response_code": response_code,
        "has_url": has_url,
        "is_error": is_error,
    })
    return {
        "interceptorOutputVersion": "1.0",
        "mcp": {"transformedGatewayResponse": {
            "statusCode": gateway_response.get("statusCode", 200),
            "body": response_body,
        }},
    }
