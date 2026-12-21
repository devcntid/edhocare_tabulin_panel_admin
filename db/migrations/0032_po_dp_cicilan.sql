-- Jawaban PO butir 1–5 (2026-12-21): DP 50% bila usia ≥28 minggu saat disetujui, cicilan tanpa lantai kelas,
-- teks konfirmasi paling lambat 2 hari kerja, paket Normal ILA, consent versi baru.

CREATE OR REPLACE FUNCTION setujui_pendaftaran(p_id bigint, p_admin bigint) RETURNS pendaftaran LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; g tagihan; minggu int;
BEGIN
  r := kunci_pendaftaran(p_id, ARRAY['menunggu_verifikasi']);
  SELECT (nilai #>> '{}')::int INTO minggu FROM konfigurasi WHERE kunci = 'milestone_minggu';
  minggu := COALESCE(minggu, 28);
  IF today_jkt() >= r.hpht + (minggu * 7) THEN
    UPDATE pendaftaran SET dp = r.target_50 WHERE id = p_id;
  END IF;
  UPDATE pendaftaran SET status_pendaftaran = 'aktif', diputuskan_pada = now() WHERE id = p_id RETURNING * INTO r;
  PERFORM kirim_templat(p_id, 'pendaftaran_disetujui', jsonb_build_object('nama', r.nama));
  g := terbitkan_dp(p_id);
  PERFORM catat_audit(p_admin, 'setujui', 'pendaftaran', p_id, NULL, jsonb_build_object('status', r.status_pendaftaran, 'tagihan_dp', g.nomor, 'jatuh_tempo', g.jatuh_tempo, 'dp', r.dp));
  RETURN r;
END $$;

DROP FUNCTION IF EXISTS terbitkan_tagihan_bulanan(bigint, text, bigint, bigint);
CREATE FUNCTION terbitkan_tagihan_bulanan(p_id bigint, p_periode text, p_nominal bigint, p_admin bigint, p_jatuh_tempo date DEFAULT NULL)
RETURNS tagihan LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; dp_periode text; due date; n int; g tagihan; hari int; saldo_skrg bigint;
BEGIN
  r := kunci_pendaftaran(p_id, ARRAY['aktif']);
  IF p_periode !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'PERIODE_TIDAK_VALID: %', p_periode USING ERRCODE = 'P0001'; END IF;
  SELECT v.saldo INTO saldo_skrg FROM v_saldo v WHERE v.pendaftaran_id = p_id;
  IF r.dp >= r.target_50 OR COALESCE(saldo_skrg, 0) >= r.target_50 THEN
    RAISE EXCEPTION 'TARGET_TERCAPAI: tagihan bulanan berhenti setelah target 50%%' USING ERRCODE = 'P0001';
  END IF;
  SELECT periode INTO dp_periode FROM tagihan WHERE pendaftaran_id = p_id AND jenis = 'dp';
  IF p_jatuh_tempo IS NULL AND p_periode <= dp_periode THEN
    RAISE EXCEPTION 'PERIODE_TIDAK_VALID: tagihan bulanan dimulai bulan setelah DP' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM tagihan WHERE pendaftaran_id = p_id AND periode = p_periode AND (p_jatuh_tempo IS NULL OR jenis = 'bulanan')) THEN
    RAISE EXCEPTION 'TAGIHAN_SUDAH_ADA: periode %', p_periode USING ERRCODE = 'P0001';
  END IF;
  IF p_nominal IS NULL OR p_nominal <= 0 THEN
    RAISE EXCEPTION 'NOMINAL_TIDAK_VALID: nominal harus > 0' USING ERRCODE = 'P0001';
  END IF;
  SELECT (nilai #>> '{}')::int INTO hari FROM konfigurasi WHERE kunci = 'hari_jatuh_tempo';
  due := COALESCE(p_jatuh_tempo, (p_periode || '-' || lpad(COALESCE(hari, 10)::text, 2, '0'))::date);
  IF due < today_jkt() THEN RAISE EXCEPTION 'PERIODE_TIDAK_VALID: jatuh tempo sudah lewat' USING ERRCODE = 'P0001'; END IF;
  SELECT count(*) + 1 INTO n FROM tagihan WHERE pendaftaran_id = p_id;
  INSERT INTO tagihan (pendaftaran_id, nomor, jenis, periode, nominal, terbit_pada, jatuh_tempo)
    VALUES (p_id, 'INV-' || right(r.nomor, 4) || '-' || lpad(n::text, 2, '0'), 'bulanan', p_periode, p_nominal, today_jkt(), due)
    RETURNING * INTO g;
  PERFORM kirim_templat(p_id, 'tagihan_bulanan_terbit', jsonb_build_object('nama', r.nama, 'periode', nama_bulan(p_periode),
    'nomor_tagihan', g.nomor, 'nominal_tagihan', fmt_rp(p_nominal), 'jatuh_tempo', fmt_tgl(due)), g.nomor);
  PERFORM catat_audit(p_admin, 'terbitkan_tagihan', 'tagihan', g.id, NULL, to_jsonb(g));
  RETURN g;
END $$;

UPDATE instruksi_pembayaran i SET isi = 'Keuangan rumah sakit mengonfirmasi setelah bukti lengkap, paling lambat 2 hari kerja. Setelah itu tagihan lunas dan saldo bertambah.'
  FROM kanal_pembayaran k
 WHERE i.kanal_id = k.id AND i.judul = 'Konfirmasi' AND k.kode IN ('transfer_bank_manual', 'tunai')
   AND i.isi LIKE '%H+1%';

INSERT INTO teks_persetujuan (versi, paragraf, catatan)
SELECT 'v2', jsonb_build_array(
  'Dengan mendaftar Pregnancy Savings+, Bunda memahami bahwa tabungan ini adalah program RS Edelweiss untuk biaya persalinan, bukan layanan bank atau dompet elektronik. Semua setoran masuk ke rekening RS Edelweiss melalui transfer bank atau tunai di kasir RS.',
  'Pembayaran dikonfirmasi tim keuangan paling lambat 2 hari kerja setelah bukti lengkap. Dana Persalinan Terkumpul di aplikasi bertambah setelah konfirmasi tersebut.',
  'Dana Persalinan Terkumpul hanya dapat dipakai untuk biaya persalinan di RS Edelweiss. Ketentuan perubahan paket, pembatalan, dan pengembalian dana mengikuti Syarat dan Ketentuan yang berlaku.',
  'Data pribadi Bunda dipakai untuk keperluan pendaftaran dan administrasi program sesuai kebijakan privasi RS Edelweiss.',
  'Bunda dapat menanyakan ketentuan ini kepada tim PMO RS Edelweiss sebelum menyetujui.'
), 'SLA konfirmasi PO: paling lambat 2 hari kerja setelah bukti lengkap.'
WHERE NOT EXISTS (SELECT 1 FROM teks_persetujuan WHERE versi = 'v2');

INSERT INTO opsi_cara_persalinan (nama) VALUES ('Normal ILA') ON CONFLICT (nama) DO NOTHING;

INSERT INTO paket (kelas_kamar, cara_persalinan, setoran_min_bulanan, tier)
SELECT k.nama, 'Normal ILA', k.setoran_min_bulanan, k.tier
  FROM opsi_kelas_kamar k
 WHERE k.nama IN ('VIP C', 'VIP B', 'VIP A', 'Suite')
ON CONFLICT (kelas_kamar, cara_persalinan) DO NOTHING;

INSERT INTO harga_paket (faskes_id, cara_id, kelas_id, harga)
SELECT f.id, c.id, k.id, v.harga
  FROM faskes f
  JOIN opsi_cara_persalinan c ON c.nama = 'Normal ILA'
  JOIN (VALUES ('VIP C', 22000000::bigint), ('VIP B', 24000000), ('VIP A', 27000000), ('Suite', 30000000)) AS v(kelas, harga) ON true
  JOIN opsi_kelas_kamar k ON k.nama = v.kelas
ON CONFLICT (faskes_id, cara_id, kelas_id) DO UPDATE SET harga = EXCLUDED.harga;
