# Connection value test vectors

`suite-a.json` is one worked example of the connection value envelope for the
suite `RSA-OAEP-256+A256GCM`, with every input fixed so that the control plane's
tests, the Governor's tests and a browser implementation can check the same
bytes:

- `binding` and `authenticatedData`: the fields the value is bound to (format
  version, suite, key names, backend, connection kind, name and mode, and when
  it was encrypted) and their RFC 8785 canonical JSON, which is the AES-GCM
  additional authenticated data;
- `dataKey`, `nonce` and `plaintext`: encrypting the plaintext with AES-256-GCM
  under these reproduces `encryptedValue.ciphertext` exactly (the 16-byte tag is
  appended);
- `encryptedValue.recipients[0].encapsulation`: the data key wrapped with
  RSA-OAEP-256 to the public key. RSA-OAEP is randomized, so an implementation
  checks this by unwrapping it with the private key, not by reproducing it.

The private key in `test-only-private-key.pem` is test-only and must never be
used outside automated tests. A real backend's private key stays inside its key
service.
