#!/usr/bin/env python3
import argparse
import json
import urllib.parse

import aws_http


ENTRY_HEADER = "x-hypershell-entry"
IDENTITY_HEADER = "x-hypershell-aws-identity"
SESSION_HEADER = "x-amzn-bedrock-agentcore-runtime-session-id"
HttpResponse = aws_http.HttpResponse


def entry_headers(region, entry_arn, *, credentials=None):
    return {
        "accept": "application/json",
        "content-type": "application/json",
        ENTRY_HEADER: entry_arn,
        IDENTITY_HEADER: aws_http.presign_identity(
            region,
            entry_arn,
            credentials=credentials,
        ),
    }


def invoke_entry(
    *,
    region,
    entry_arn,
    entry_url,
    invocation_path,
    body,
    credentials=None,
    opener=None,
):
    return aws_http.signed_request(
        region=region,
        service="bedrock-agentcore",
        method="POST",
        url=f"{entry_url.rstrip('/')}/{invocation_path.lstrip('/')}",
        headers=entry_headers(region, entry_arn, credentials=credentials),
        body=body,
        credentials=credentials,
        opener=opener,
    )


def invoke_runtime(
    *,
    region,
    runtime_arn,
    qualifier,
    body,
    credentials=None,
    opener=None,
    timeout=None,
):
    escaped_arn = urllib.parse.quote(runtime_arn, safe="")
    query = urllib.parse.urlencode({"qualifier": qualifier})
    return aws_http.signed_request(
        region=region,
        service="bedrock-agentcore",
        method="POST",
        url=(
            f"https://bedrock-agentcore.{region}.amazonaws.com/"
            f"runtimes/{escaped_arn}/invocations?{query}"
        ),
        headers={"content-type": "application/json", "accept": "application/json"},
        body=body,
        credentials=credentials,
        opener=opener,
        timeout=timeout,
    )


def run_id(response):
    values = response.headers.get(SESSION_HEADER, [])
    if len(values) != 1 or not values[0]:
        raise ValueError("The entry response must contain exactly one session header.")
    return values[0]


def run_url(run_api_url, run_id_value, suffix=""):
    escaped = urllib.parse.quote(run_id_value, safe="")
    return f"{run_api_url.rstrip('/')}/api/v1/runs/{escaped}{suffix}"


def read_status(*, region, run_api_url, run_id, credentials=None, opener=None):
    return aws_http.signed_request(
        region=region,
        service="lambda",
        method="GET",
        url=run_url(run_api_url, run_id),
        credentials=credentials,
        opener=opener,
    )


def cancel_run(*, region, run_api_url, run_id, credentials=None, opener=None):
    return aws_http.signed_request(
        region=region,
        service="lambda",
        method="POST",
        url=run_url(run_api_url, run_id, "/cancel"),
        credentials=credentials,
        opener=opener,
    )


def invoke_command(args):
    with open(args.body_file, "rb") as source:
        body = source.read()
    response = invoke_entry(
        region=args.region,
        entry_arn=args.entry_arn,
        entry_url=args.entry_url,
        invocation_path=args.invocation_path,
        body=body,
    )
    aws_http.write_response(
        response,
        headers_file=args.headers_file,
        output=args.output,
    )


def runtime_command(args):
    with open(args.body_file, "rb") as source:
        body = source.read()
    response = invoke_runtime(
        region=args.region,
        runtime_arn=args.runtime_arn,
        qualifier=args.qualifier,
        body=body,
        timeout=args.timeout_seconds,
    )
    with open(args.headers_file, "w", encoding="utf-8") as destination:
        json.dump(response.headers, destination, sort_keys=True)
    with open(args.output, "wb") as destination:
        destination.write(response.body)
    with open(args.status_file, "w", encoding="utf-8") as destination:
        destination.write(str(response.status))


def run_id_command(args):
    with open(args.headers_file, encoding="utf-8") as source:
        headers = json.load(source)
    print(run_id(HttpResponse(200, headers, b"")))


def status_command(args):
    response = read_status(
        region=args.region,
        run_api_url=args.run_api_url,
        run_id=args.run_id,
    )
    aws_http.write_response(
        response,
        headers_file=args.headers_file,
        output=args.output,
    )


def cancel_command(args):
    response = cancel_run(
        region=args.region,
        run_api_url=args.run_api_url,
        run_id=args.run_id,
    )
    aws_http.write_response(
        response,
        headers_file=args.headers_file,
        output=args.output,
    )


def add_response_files(command):
    command.add_argument("--headers-file", required=True)
    command.add_argument("--output", required=True)


def parser():
    root = argparse.ArgumentParser()
    subparsers = root.add_subparsers(required=True)

    invoke = subparsers.add_parser("invoke")
    invoke.add_argument("--region", required=True)
    invoke.add_argument("--entry-arn", required=True)
    invoke.add_argument("--entry-url", required=True)
    invoke.add_argument("--invocation-path", required=True)
    invoke.add_argument("--body-file", required=True)
    add_response_files(invoke)
    invoke.set_defaults(run=invoke_command)

    runtime = subparsers.add_parser("runtime")
    runtime.add_argument("--region", required=True)
    runtime.add_argument("--runtime-arn", required=True)
    runtime.add_argument("--qualifier", required=True)
    runtime.add_argument("--body-file", required=True)
    runtime.add_argument("--timeout-seconds", required=True, type=int)
    runtime.add_argument("--status-file", required=True)
    add_response_files(runtime)
    runtime.set_defaults(run=runtime_command)

    run_id_parser = subparsers.add_parser("run-id")
    run_id_parser.add_argument("--headers-file", required=True)
    run_id_parser.set_defaults(run=run_id_command)

    for name, action in (("status", status_command), ("cancel", cancel_command)):
        command = subparsers.add_parser(name)
        command.add_argument("--region", required=True)
        command.add_argument("--run-api-url", required=True)
        command.add_argument("--run-id", required=True)
        add_response_files(command)
        command.set_defaults(run=action)

    return root


def main():
    args = parser().parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
