#!/usr/bin/env python3
import argparse
import json
import urllib.error
import urllib.request

from botocore.auth import SigV4Auth, SigV4QueryAuth
from botocore.awsrequest import AWSRequest
from botocore.session import Session


def credentials():
    value = Session().get_credentials()
    if value is None:
        raise SystemExit("AWS credentials are unavailable.")
    return value.get_frozen_credentials()


def presign(args):
    request = AWSRequest(
        method="GET",
        url=f"https://sts.{args.region}.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15",
        headers={"x-hypershell-entry": args.entry_arn},
    )
    SigV4QueryAuth(credentials(), "sts", args.region, expires=60).add_auth(request)
    print(request.prepare().url)


def request(args):
    headers = {name.strip(): value.strip() for name, value in (item.split(":", 1) for item in args.header)}
    body = open(args.body_file, "rb").read() if args.body_file else b""
    signed = AWSRequest(method=args.method, url=args.url, data=body, headers=headers)
    SigV4Auth(credentials(), args.service, args.region).add_auth(signed)
    prepared = signed.prepare()
    outgoing = urllib.request.Request(prepared.url, data=body or None, method=args.method, headers=dict(prepared.headers))
    try:
        response = urllib.request.urlopen(outgoing)
    except urllib.error.HTTPError as error:
        response = error
    response_headers = {name.lower(): response.headers.get_all(name) for name in response.headers.keys()}
    with open(args.headers_file, "w", encoding="utf-8") as output:
        json.dump(response_headers, output, sort_keys=True)
    with open(args.output, "wb") as output:
        output.write(response.read())
    if not 200 <= response.status < 300:
        raise SystemExit(f"HTTP request failed with status {response.status}.")


parser = argparse.ArgumentParser()
subparsers = parser.add_subparsers(required=True)
presign_parser = subparsers.add_parser("presign-identity")
presign_parser.add_argument("--region", required=True)
presign_parser.add_argument("--entry-arn", required=True)
presign_parser.set_defaults(run=presign)
request_parser = subparsers.add_parser("request")
request_parser.add_argument("--region", required=True)
request_parser.add_argument("--service", required=True)
request_parser.add_argument("--method", required=True)
request_parser.add_argument("--url", required=True)
request_parser.add_argument("--header", action="append", default=[])
request_parser.add_argument("--body-file")
request_parser.add_argument("--headers-file", required=True)
request_parser.add_argument("--output", required=True)
request_parser.set_defaults(run=request)
args = parser.parse_args()
args.run(args)
