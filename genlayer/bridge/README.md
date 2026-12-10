# GenLayer risk bridge

This server-side adapter uses the documented `genlayer-js` client flow: create a client, estimate fees, write the Intelligent Contract call, and wait for finalization. It validates the returned decision before handing it to an EVM writer.

The relayer remains trusted and must hold `RELAYER_ROLE`; this is not cryptographic proof verification. Live GenLayer consensus is not claimed or tested here. The default chain is `localnet`.
