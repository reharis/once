# Once API v1 conformance cases

These cases check the [server API](../../api/v1.md). They add no requirements.

Run each case independently with a fresh record unless stated otherwise.
Let T be the record’s failure threshold. Run expiry cases only when a
deadline is configured. Keep unrelated rate and size limits from interfering.

| Sequence | Expected outcome |
| --- | --- |
| Create, retrieve correctly, retrieve again | 201, 200 with byte-identical blob, 404 |
| Create twice with same key and different blobs | 201, 409, first blob remains |
| Submit a 63-byte or 65-byte retrieval body within transport limits | 400, no state change |
| T unknown IDs, then correct retrieval | T empty 404s, then 200 |
| T − 1 mismatches, duplicate create, one mismatch, correct retrieval | T − 1 empty 404s, 409, 404, 404 |
| T − 1 mismatches, then correct retrieval | T − 1 empty 404s, then 200 |
| T concurrent mismatches, then correct retrieval | T + 1 empty 404s |
| GET on retrieval path, then correct POST | 405, then 200 |
| Create with empty blob, then with one byte | 400, then 201 |
| Lower the creation limit below a stored blob’s size, then retrieve | 200 with original blob |
| Two concurrent correct retrievals with successful delivery | One 200 and one 404 |
| Correct retrieval exactly at expiry | 404 |
| Disconnect after consumption commits, then retrieve again | 404 on second request |
