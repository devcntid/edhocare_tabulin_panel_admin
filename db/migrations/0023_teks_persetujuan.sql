-- Consent text (E-01 teks_persetujuan / versi_persetujuan) moves from code (lib/program.ts) to the database so admins can edit it
-- without an app release. Each save is a new immutable row with the next version (v1, v2, ...); the newest row is the active one.
-- Enrollment (E-04) must send the active version, otherwise 409 VERSI_PERSETUJUAN_BERUBAH and the patient re-reads and re-agrees.
CREATE TABLE teks_persetujuan (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  versi text NOT NULL UNIQUE CHECK (versi ~ '^v[0-9]+$'),
  paragraf jsonb NOT NULL CHECK (jsonb_typeof(paragraf) = 'array' AND jsonb_array_length(paragraf) > 0),
  catatan text NOT NULL CHECK (length(btrim(catatan)) > 0),
  dibuat_oleh bigint REFERENCES pengguna_admin(id),
  dibuat_pada timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER teks_persetujuan_append_only BEFORE UPDATE OR DELETE ON teks_persetujuan
  FOR EACH ROW EXECUTE FUNCTION tolak_ubah();

-- v1 keeps the version existing enrollments already carry; the text is the one the app showed (VA wording replaced, MVP 2026-12-03).
INSERT INTO teks_persetujuan (versi, paragraf, catatan) VALUES ('v1', jsonb_build_array(
  'Dengan mendaftar Pregnancy Savings+, Bunda memahami bahwa tabungan ini adalah program RS Edelweiss untuk biaya persalinan, bukan layanan bank atau dompet elektronik. Semua setoran masuk ke rekening RS Edelweiss melalui transfer bank atau tunai di kasir RS.',
  'Pembayaran dikonfirmasi tim keuangan paling cepat H+1 hari kerja setelah transfer. Dana Persalinan Terkumpul di aplikasi bertambah setelah konfirmasi tersebut.',
  'Dana Persalinan Terkumpul hanya dapat dipakai untuk biaya persalinan di RS Edelweiss. Ketentuan perubahan paket, pembatalan, dan pengembalian dana mengikuti Syarat dan Ketentuan yang berlaku.',
  'Data pribadi Bunda dipakai untuk keperluan pendaftaran dan administrasi program sesuai kebijakan privasi RS Edelweiss.',
  'Bunda dapat menanyakan ketentuan ini kepada tim PMO RS Edelweiss sebelum menyetujui.'
), 'Teks awal dari aplikasi (MVP transfer dan tunai), menunggu konfirmasi PMO/legal Edelweiss (G-22).');

-- Payment method order as in the MVP demo: Transfer bank first, then Tunai di kasir RS. Only when neither was reordered by an admin
-- (still the seed order with tunai before transfer); admins can change it later on /pembayaran.
UPDATE kanal_pembayaran k SET urutan = CASE k.kode WHEN 'transfer_bank_manual' THEN x.u_tunai ELSE x.u_transfer END
  FROM (SELECT max(urutan) FILTER (WHERE kode = 'tunai') AS u_tunai, max(urutan) FILTER (WHERE kode = 'transfer_bank_manual') AS u_transfer
          FROM kanal_pembayaran) x
 WHERE k.kode IN ('transfer_bank_manual', 'tunai') AND x.u_tunai < x.u_transfer
   AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.entitas = 'kanal_pembayaran' AND a.sesudah ? 'urutan');
