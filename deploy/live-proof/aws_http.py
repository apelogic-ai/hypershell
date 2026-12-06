#!/usr/bin/env python3
import argparse
import json
import urllib.error
import urllib.request
from dataclasses import dataclass

from botocore.auth import SigV4Auth, SigV4QueryAuth
from botocore.awsrequest import AWSRequest
from botocore.session import Session


@dataclass(frozen=True)
class HttpResponse:
    status: int
    headers: dict[str, list[str]]
    body: bytes


def load_credentials():
    value = Session().get_credentials()
    if value is None:
        raise SystemExit("AWS credentials are unavailable.")
    return value.get_frozen_credentials()


def presign_identity(region, entry_arn, *, credentials=None):
    request = AWSRequest(
        method="GET",
        url=f"https://sts.{region}.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15",
        headers={"x-hypershell-entry": entry_arn},
    )
    SigV4QueryAuth(
        credentials or load_credentials(), "sts", region, expires=60
    ).add_auth(request)
    return request.prepare().url


def signed_request(
    *,
    region,
    service,
    method,
    url,
    headers=None,
    body=b"",
    credentials=None,
    opener=None,
    timeout=None,
):
    signed = AWSRequest(
        method=method,
        url=url,
        data=body,
        headers=headers or {},
    )
    SigV4Auth(credentials or load_credentials(), service, region).add_auth(signed)
    prepared = signed.prepare()
    outgoing = urllib.request.Request(
        prepared.url,
        data=body or None,
        method=method,
        headers=dict(prepared.headers),
    )
    try:
        open_request = opener or urllib.request.urlopen
        response = (
            open_request(outgoing)
            if timeout is None
            else open_request(outgoing, timeout=timeout)
        )
    except urllib.error.HTTPError as error:
        response = error
    response_headers = {
        name.lower(): response.headers.get_all(name) for name in response.headers.keys()
    }
    return HttpResponse(response.status, response_headers, response.read())


def write_response(response, *, headers_file, output):
    with open(headers_file, "w", encoding="utf-8") as destination:
        json.dump(response.headers, destination, sort_keys=True)
    with open(output, "wb") as destination:
        destination.write(response.body)
    if not 200 <= response.status < 300:
        raise SystemExit(f"HTTP request failed with status {response.status}.")


def presign_command(args):
    print(presign_identity(args.region, args.entry_arn))


def request_command(args):
    headers = {
        name.strip(): value.strip()
        for name, value in (item.split(":", 1) for item in args.header)
    }
    body = open(args.body_file, "rb").read() if args.body_file else b""
    response = signed_request(
        region=args.region,
        service=args.service,
        method=args.method,
        url=args.url,
        headers=headers,
        body=body,
    )
    write_response(response, headers_file=args.headers_file, output=args.output)


def parser():
    root = argparse.ArgumentParser()
    subparsers = root.add_subparsers(required=True)
    presign_parser = subparsers.add_parser("presign-identity")
    presign_parser.add_argument("--region", required=True)
    presign_parser.add_argument("--entry-arn", required=True)
    presign_parser.set_defaults(run=presign_command)
    request_parser = subparsers.add_parser("request")
    request_parser.add_argument("--region", required=True)
    request_parser.add_argument("--service", required=True)
    request_parser.add_argument("--method", required=True)
    request_parser.add_argument("--url", required=True)
    request_parser.add_argument("--header", action="append", default=[])
    request_parser.add_argument("--body-file")
    request_parser.add_argument("--headers-file", required=True)
    request_parser.add_argument("--output", required=True)
    request_parser.set_defaults(run=request_command)
    return root


def main():
    args = parser().parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
