# Legacy SRIX4K read-only support

This guide documents read-only support for the legacy STMicroelectronics
SRIX4K family used on ISO14443-B/ST25TB/SR radio. It is distinct from
NFC-V/ISO15693 SLIX and from ST25TB512 variants.

## Requirements

- Chameleon Ultra with firmware containing this SRIX4K reader implementation.
- A physical, authorized SRIX4K laboratory tag.
- Native `chameleon` CLI built for the host operating system.
- USB connection to the device.

The CLI and Web interface can write supported four-byte SRIX4K user blocks.
MyKey/COGES credit, vendor and reset operations are implemented as
application-level block plans and require explicit confirmation. They must be
verified on physical hardware before production use.

## Build

Build the native CLI:

```sh
./dev build cli
```

Build firmware from the repository root:

```sh
./dev build
```

Use the resulting package according to the normal Chameleon Unleashed
firmware-update procedure. This implementation does not flash a device
automatically.

## Read commands

```sh
chameleon hf srix4k info
chameleon hf srix4k uid
chameleon hf srix4k read --block 0
chameleon hf srix4k read --block 127
chameleon hf srix4k dump --output srix4k_dump.bin
```

The output file must have a `.bin` extension. Existing files are not
overwritten.

## Binary dump format

The dump is 520 bytes:

| Offset | Length | Content |
|---|---:|---|
| 0 | 8 | Eight-byte UID |
| 8 | 512 | Blocks 0 through 127, 4 bytes each |

Dump export does not include the system block or emulator metadata.

## Verification and limitations

The implementation verifies:

- UID family `D0`
- ST manufacturer code `02`
- SRIX4K product code `03`
- reported geometry of 128 blocks
- block size of 4 bytes
- UID consistency during reads and dumps

A tag is not declared SRIX4K merely because it responds to a generic
ST25TB/SR-family command.

The following have not been validated on physical hardware:

- real SRIX4K inventory and UID timing
- each of the 128 block reads
- system-block behavior
- protected or inaccessible blocks
- write or lock behavior
