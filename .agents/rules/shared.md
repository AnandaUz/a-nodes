---
description: Shared contracts and bitmask packing rules
globs: "shared/**/*"
scope: "shared/**/*"
---

# Shared & Bitmask Directives

- **Single Source of Truth:** All packed bitmask layouts (`s`, `L`, `A`, `D`, `P`) and helper functions (`extractLIDFromS`, `patchLIDInS`, `extractFlagsFromS`, `patchFlagInS`, `packL`, `unpackL`, `TPackedData`) live in [INodeDB.ts](file:///a:/a-node_2.0/shared/types/INodeDB.ts).
- **Unsigned 32-bit Math:** Every bitwise composition or shift MUST end with `>>> 0` to avoid signed Int32 overflow (especially 17-bit `parentLID` shifted by 15 bits in `L`).
- **Compact Schema:** Never add top-level fields to `INodeDB` for small flags/enums without explicit user agreement; pack into existing bitfields.
- **TypeScript (`erasableSyntaxOnly`):** No `enum` or constructor parameter properties; use `as const` objects and string/number union types.
- **Contract Safety:** Any change to bit widths, offsets, or flags MUST be covered by round-trip unit tests (`toDB`/`fromDB` and boundary values).
