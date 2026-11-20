---
description: Server-side Express, MongoDB and security rules
globs: "server/**/*"
scope: "server/**/*"
---

# Server & Database Directives

- **Multi-Tenancy & Authorization:**
  - ALL MongoDB operations (`find`, `findOne`, `updateOne`, `bulkWrite`, `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndDelete`) on `Node` MUST scope by owner `UI: req.user.id` (ObjectId) or verified page ownership (`pI`).
  - In save/upsert flows, always stamp `UI` from authenticated `req.user.id` on every persisted record; never trust client-supplied `UI`.
- **Error Handling:**
  - Never swallow errors silently in `catch` blocks (no `catch (e) { return null; }` returning 200).
  - Always log error stack with context and respond with appropriate HTTP status (4xx/500).
- **Mongoose Indexing:**
  - Queries must align with defined indexes in [Node.ts](file:///a:/a-node_2.0/server/src/models/Node.ts): `{ pI: 1, inTrash: 1 }`, `{ pI: 1, lU: 1 }`, `{ UI: 1 }`, `{ T: 1, UI: 1 }`, `{ _id: 1, T: 1, UI: 1 }`, `{ c: 1 }`.
- **Binary / Packed Data:**
  - Validate packed bitfields (`s`, `L`, `A`, `D`, `P`) via Zod DTO schemas before persisting; reject payloads outside uint32/defined bit ranges.
