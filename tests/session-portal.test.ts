// POST /api/v1/session: Portal Pasien token in (verified once with GET /me), Tabulin patient token out.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
const URL = process.env.TEST_DATABASE_URL ?? "postgresql://USER:PASSWORD@localhost:5432/tabulin_test";
process.env.DATABASE_URL = URL;
process.env.SESSION_SECRET = "test-session-secret-0123456789-abcdefghij";
process.env.PORTAL_PASIEN_BASE_URL = "https://portal.test/api";

let POST: typeof import("@/app/api/v1/session/route").POST, db: Client;
const realFetch = globalThis.fetch;

type MeOpt = { uid?: string; rms?: [string, string][]; nama?: [string, string | null]; hp?: string | null };
let uidN = 0;
const me = ({ uid = `u-${++uidN}`, rms = [["RSEB", "00-11-22-33"]], nama = ["Siti", "Aminah"], hp = "+62 812-3456-7890" }: MeOpt = {}) => ({
  person: { uid, givenName: nama[0], familyName: nama[1] },
  linkedHospitals: rms.map(([hospitalCode, medicalRecordNumber]) => ({ hospitalCode, hospitalName: hospitalCode, medicalRecordNumber, profileSource: "x" })),
  contacts: [
    { uid: "c0", telecomSystem: "email", telecomValue: "a@b.c", isLogin: false },
    ...(hp ? [{ uid: "c1", telecomSystem: "phone", telecomValue: hp, isLogin: true, verifiedAt: "2026-01-01T00:00:00Z" }] : []),
  ],
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const portal = (impl: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
  const spy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => impl(String(url), init));
  globalThis.fetch = spy as unknown as typeof fetch;
  return spy;
};
let ipN = 0;
const call = (token: string | null = "portal-token", body?: unknown) =>
  POST(new Request("http://localhost/api/v1/session", {
    method: "POST",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": `10.0.0.${++ipN}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
const pasien = async (rm: string) => (await db.query("SELECT nama, no_hp, dihapus_pada FROM pasien WHERE no_rm = $1", [rm])).rows;

beforeAll(async () => {
  if (!["localhost", "127.0.0.1"].includes(new globalThis.URL(URL).hostname)) throw new Error("tests only run against a local database");
  db = new Client({ connectionString: URL });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const dir = join(process.cwd(), "db", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.query(readFileSync(join(dir, f), "utf8"));
  ({ POST } = await import("@/app/api/v1/session/route"));
}, 30_000);
afterEach(() => {
  globalThis.fetch = realFetch;
});
afterAll(async () => {
  await db.end();
});

describe("POST /api/v1/session", () => {
  it("creates the patient from /me (201), token sub = RM from /me, body RM ignored, phone normalized", async () => {
    const f = portal(() => json(200, me()));
    const r = await call("portal-token", { no_rm: "RM-PALSU", nama: "Palsu", no_hp: "081111111111" });
    expect(r.status).toBe(201);
    const b = await r.json();
    expect(b).toMatchObject({ token_type: "Bearer", expires_in: 86400, dibuat: true });
    const { verifikasiTokenPasien } = await import("@/lib/pasien-token");
    expect(await verifikasiTokenPasien(b.access_token)).toBe("00-11-22-33");
    expect(await pasien("RM-PALSU")).toEqual([]);
    expect(await pasien("00-11-22-33")).toEqual([{ nama: "Siti Aminah", no_hp: "08123456789" + "0", dihapus_pada: null }]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][0]).toBe("https://portal.test/api/me");
    expect((f.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe("Bearer portal-token");
  });

  it("answers 200 for an existing patient without touching name or phone", async () => {
    portal(() => json(200, me({ nama: ["Nama", "Baru"], hp: "089999999999" })));
    const r = await call();
    expect(r.status).toBe(200);
    expect((await r.json()).dibuat).toBe(false);
    expect(await pasien("00-11-22-33")).toEqual([expect.objectContaining({ nama: "Siti Aminah", no_hp: "081234567890" })]);
  });

  it("an existing patient needs no name or phone from /me", async () => {
    portal(() => json(200, me({ nama: ["", null], hp: null })));
    expect((await call()).status).toBe(200);
  });

  it("a masked phone is not stored: the patient is created with a name only (201, no_hp null)", async () => {
    portal(() => json(200, { ...me({ rms: [["RSEB", "00-55-66-77"]], hp: null }), contacts: [{ uid: "c1", telecomSystem: "phone", telecomValue: "62821****0818", isLogin: true }] }));
    expect((await call()).status).toBe(201);
    expect((await pasien("00-55-66-77"))[0].no_hp).toBeNull();
  });
  it("a new patient without a name is 422 PROFIL_TIDAK_LENGKAP and nothing is written", async () => {
    portal(() => json(200, me({ rms: [["RSEB", "RM-NOHP"]], nama: ["", null] })));
    const r = await call();
    expect(r.status).toBe(422);
    expect((await r.json()).error.code).toBe("PROFIL_TIDAK_LENGKAP");
    expect(await pasien("RM-NOHP")).toEqual([]);
  });

  it("a deactivated patient is 409 PASIEN_DIHAPUS", async () => {
    await db.query("INSERT INTO pasien (no_rm,nama,no_hp,dihapus_pada) VALUES ('RM-DEL','X','081200000001', now())");
    portal(() => json(200, me({ rms: [["RSEB", "RM-DEL"]] })));
    const r = await call();
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("PASIEN_DIHAPUS");
  });

  it("same RM at two hospitals is fine; two different RMs is 409 RM_GANDA; none is 403 RM_TIDAK_TERHUBUNG", async () => {
    portal(() => json(200, me({ rms: [["RSEB", "00-11-22-33"], ["RSBSC", " 00-11-22-33 "]] })));
    expect((await call()).status).toBe(200);
    portal(() => json(200, me({ rms: [["RSEB", "00-11-22-33"], ["RSBSC", "99-99-99-99"]] })));
    const ganda = await call();
    expect(ganda.status).toBe(409);
    expect((await ganda.json()).error.code).toBe("RM_GANDA");
    expect(await pasien("99-99-99-99")).toEqual([]);
    portal(() => json(200, me({ rms: [["RSEB", ""]] })));
    const kosong = await call();
    expect(kosong.status).toBe(403);
    expect((await kosong.json()).error.code).toBe("RM_TIDAK_TERHUBUNG");
  });

  it("no Bearer: 401 without calling the Portal; Portal 401/403: 401 TOKEN_PORTAL_TIDAK_VALID", async () => {
    const f = portal(() => json(401, {}));
    expect((await call(null)).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
    for (const status of [401, 403]) {
      portal(() => json(status, {}));
      const r = await call();
      expect(r.status).toBe(401);
      expect((await r.json()).error.code).toBe("TOKEN_PORTAL_TIDAK_VALID");
    }
  });

  it("Portal 5xx is retried once then 503 (never a token); a network error then success works", async () => {
    const f5 = portal(() => json(502, {}));
    const r = await call();
    expect(r.status).toBe(503);
    expect((await r.json()).error.code).toBe("PORTAL_TIDAK_TERSEDIA");
    expect(f5).toHaveBeenCalledTimes(2);
    let n = 0;
    portal(() => {
      if (++n === 1) throw new TypeError("network");
      return json(200, me());
    });
    expect((await call()).status).toBe(200);
    portal(() => json(200, { person: {} }));
    expect((await call()).status).toBe(503);
  });

  it("is rate limited per IP (429) and per Portal uid", async () => {
    portal(() => json(200, me({ uid: "u-limit" })));
    let status = 0;
    for (let i = 0; i < 12; i++) status = (await call()).status;
    expect(status).toBe(429);
    const sameIp = () => POST(new Request("http://localhost/api/v1/session", { method: "POST", headers: { authorization: "Bearer t", "x-forwarded-for": "10.9.9.9" } }));
    portal(() => json(200, me()));
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await sameIp()).status;
    expect(last).toBe(429);
  });

  it("the old key routes are gone and other /api/v1 calls never contact the Portal", async () => {
    for (const gone of ["token", "sinkron-pasien"]) expect(existsSync(join(process.cwd(), "app", "api", "integrasi", gone, "route.ts"))).toBe(false);
    const f = portal(() => json(200, me()));
    const s = await (await call()).json();
    f.mockClear();
    const prog = await import("@/app/api/v1/program/route");
    const res = await prog.GET(new Request("http://localhost/api/v1/program", { headers: { authorization: `Bearer ${s.access_token}` } }), {} as never);
    expect(res.status).toBe(200);
    expect(f).not.toHaveBeenCalled();
  });
});
