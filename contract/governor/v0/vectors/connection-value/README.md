# Connection value test vectors

`suite-a.json`, `suite-a-delegated.json` and `suite-a-parameters.json` are worked examples of the
connection value envelope for the suite `RSA-OAEP-256+A256GCM`, with every input
fixed so that the control plane's tests, the Governor's tests and a browser
implementation can check the same bytes:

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

The first example is a service connection with plain ASCII members and a
2048-bit key. That size is below the 3072-bit floor for a key a backend may
publish; it keeps the example small. The second is a delegated connection: its
binding also carries `subjectRef`, the user the connection acts for, its
free-text members hold characters that canonical JSON must escape or keep as
UTF-8, and its key is 4096 bits, the size a backend uses. Each file names its
private key in `privateKeyFile`. The third is a service connection whose
system needs non-secret parameters (which site it reaches): its binding also
carries `parameters`, the connection's parameters object, present only when a
connection has any. Canonical JSON orders the object's members, so the order
they were written in does not change the bytes.

The private keys in this directory are test-only and must never be used outside
automated tests. A real backend's private key stays inside its key
service.
