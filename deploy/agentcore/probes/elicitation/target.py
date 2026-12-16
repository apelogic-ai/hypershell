"""Minimal MCP-over-Function-URL target for the throwaway elicitation probe."""

from __future__ import annotations

import base64
import json
import logging
import os
from typing import Any


LOGGER = logging.getLogger()
LOGGER.setLevel(logging.INFO)


def _safe_number(value: Any) -> int | float | None:
    return value if type(value) in {int, float} else None


def _response(status: int, body: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json"},
        "body": json.dumps(body or {}, separators=(",", ":")),
    }


def _error(request_id: Any, code: int, message: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return {"jsonrpc": "2.0", "id": request_id, "error": error}


def handler(event: dict[str, Any], _context: Any) -> dict[str, Any]:
    expected_path = "/" + os.environ.get("PROBE_PATH", "")
    if not os.environ.get("PROBE_PATH") or event.get("rawPath") != expected_path:
        return _response(404, {"error": "Not found"})

    try:
        raw_body = event.get("body", "")
        if event.get("isBase64Encoded"):
            raw_body = base64.b64decode(raw_body).decode("utf-8")
        request = json.loads(raw_body)
    except (TypeError, ValueError, UnicodeDecodeError):
        return _response(400, _error(None, -32700, "Parse error"))

    method = request.get("method")
    request_id = request.get("id")
    if method == "notifications/initialized":
        return {"statusCode": 202, "headers": {}, "body": ""}
    if method == "initialize":
        params = request.get("params")
        requested_version = params.get("protocolVersion") if isinstance(params, dict) else None
        protocol_version = requested_version if isinstance(requested_version, str) else "2025-11-25"
        return _response(200, {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "protocolVersion": protocol_version,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "elicitation-probe", "version": "1"},
            },
        })
    if method == "tools/list":
        return _response(200, {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {"tools": [
                {"name": "normal", "description": "Return a normal tool result.", "inputSchema": {"type": "object"}},
                {"name": "consent", "description": "Return an elicitation error.", "inputSchema": {"type": "object"}},
                {"name": "refused", "description": "Must be refused before the target.", "inputSchema": {"type": "object"}},
            ]},
        })
    if method != "tools/call":
        return _response(200, _error(request_id, -32601, "Method not found"))

    params = request.get("params")
    name = params.get("name") if isinstance(params, dict) else None
    case = name if name in {"normal", "consent", "refused"} else "unknown"
    LOGGER.info("PROBE %s", json.dumps({"id": _safe_number(request_id), "case": case}, separators=(",", ":")))

    if name == "normal":
        return _response(200, {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {"content": [{"type": "text", "text": "ordinary-response"}]},
        })
    if name == "consent":
        return _response(200, _error(request_id, -32042, "Consent required", {
            "elicitations": [{"url": "https://consent.example.invalid/continue"}],
        }))
    if name == "refused":
        return _response(200, _error(request_id, -32603, "Request-side refusal did not run"))
    return _response(200, _error(request_id, -32602, "Unknown tool"))
