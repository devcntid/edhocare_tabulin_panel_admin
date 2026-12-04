-- Rekonsiliasi konfirmasi_setoran setelah merge main ke crud_tabulin.
-- Urutan nama berkas: 0022_konfirmasi_manual_tagihan_gateway (main, mungkin sudah di produksi) berjalan SEBELUM 0022_mvp_tanpa_va (cabang ini).
-- Tanpa berkas ini, definisi MVP (0022_mvp_tanpa_va) menimpa definisi main dan perilaku main hilang. Berkas lama tidak diubah (checksum terkunci);
-- fungsi dibuat ulang di sini sebagai definisi akhir. Bila dua aturan berbeda, yang menang:
--   * Tanggal bayar  : aturan MVP D2 (hari ini atau sebelumnya boleh; hanya SETELAH hari ini ditolak). Aturan main "harus sebelum hari ini (H+1)" dibuang.
--   * Tagihan dengan pembayaran gateway menunggu: aturan main (pembayaran gateway ditutup 'kedaluwarsa', konfirmasi lanjut). Pengecualian MENUNGGU_GATEWAY dibuang.
--   * Klaim menunggu ikut dikonfirmasi oleh admin yang sama (diputuskan_oleh) dan notifikasi tagihan_lunas: aturan MVP.
--   * Tabel bukti_setoran (main) tetap dipakai apa adanya oleh aplikasi; fungsi ini tidak menyentuhnya.

CREATE OR REPLACE FUNCTION konfirmasi_setoran(p_id bigint, p_tanggal_bayar date, p_nominal bigint, p_tagihan_id bigint, p_admin bigint, p_kanal_id bigint DEFAULT NULL)
RETURNS transaksi LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; g tagihan; saldo_lama bigint; saldo_baru bigint; jns text; t transaksi; kn kanal_pembayaran;
BEGIN
  r := kunci_pendaftaran(p_id, ARRAY['aktif']);
  IF p_nominal IS NULL OR p_nominal <= 0 THEN RAISE EXCEPTION 'NOMINAL_TIDAK_VALID: nominal harus > 0' USING ERRCODE = 'P0001'; END IF;
  IF p_tanggal_bayar IS NULL OR p_tanggal_bayar > today_jkt() THEN
    RAISE EXCEPTION 'TANGGAL_TIDAK_VALID: tanggal bayar tidak boleh setelah hari ini' USING ERRCODE = 'P0001';
  END IF;
  IF p_kanal_id IS NOT NULL THEN
    SELECT * INTO kn FROM kanal_pembayaran WHERE id = p_kanal_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'TIDAK_DITEMUKAN: metode pembayaran' USING ERRCODE = 'P0001'; END IF;
    IF NOT kn.aktif OR kn.jenis = 'va' THEN
      RAISE EXCEPTION 'METODE_TIDAK_VALID: metode % tidak bisa dipakai untuk konfirmasi manual', kn.nama USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF p_tagihan_id IS NOT NULL THEN
    SELECT * INTO g FROM tagihan WHERE id = p_tagihan_id AND pendaftaran_id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TIDAK_DITEMUKAN: tagihan' USING ERRCODE = 'P0001'; END IF;
    IF g.status = 'lunas' THEN RAISE EXCEPTION 'TAGIHAN_SUDAH_LUNAS: %', g.nomor USING ERRCODE = 'P0001'; END IF;
    -- Pembayaran gateway yang masih menunggu ditutup (bukan ditolak): pasien membayar lewat transfer/tunai. Bila gateway tetap membayar,
    -- callback mencatatnya sebagai setoran tambahan.
    UPDATE pembayaran_gateway SET status = 'kedaluwarsa', diperbarui_pada = now() WHERE tagihan_id = g.id AND status = 'menunggu';
    IF p_nominal < g.nominal THEN RAISE EXCEPTION 'NOMINAL_KURANG: minimal % untuk tagihan %', g.nominal, g.nomor USING ERRCODE = 'P0001'; END IF;
    jns := CASE WHEN g.jenis = 'dp' THEN 'DP' WHEN p_nominal > g.nominal THEN 'Setoran bulanan + tambahan' ELSE 'Setoran bulanan' END;
  ELSE
    jns := 'Setoran tambahan';
  END IF;
  SELECT saldo INTO saldo_lama FROM v_saldo WHERE pendaftaran_id = p_id;
  saldo_baru := saldo_lama + p_nominal;
  INSERT INTO transaksi (nomor, pendaftaran_id, tagihan_id, jenis, nominal_transaksi, tanggal_bayar, saldo_setelah, dikonfirmasi_oleh, kanal_id)
    VALUES ('TRX-' || to_char(p_tanggal_bayar, 'YYMMDD') || '-' || lpad(nextval('transaksi_seq')::text, 4, '0'),
            p_id, p_tagihan_id, jns, p_nominal, p_tanggal_bayar, saldo_baru, p_admin, p_kanal_id)
    RETURNING * INTO t;
  IF p_tagihan_id IS NOT NULL THEN
    UPDATE tagihan SET status = 'lunas', ref_transaksi = t.nomor WHERE id = p_tagihan_id;
    UPDATE klaim_pembayaran SET status = 'dikonfirmasi', diputuskan_pada = now(), diputuskan_oleh = p_admin
      WHERE tagihan_id = p_tagihan_id AND status = 'menunggu_konfirmasi';
    PERFORM kirim_templat(p_id, 'tagihan_lunas', jsonb_build_object('nama', r.nama, 'nomor_tagihan', g.nomor, 'nomor_transaksi', t.nomor,
      'nominal', fmt_rp(p_nominal), 'saldo', fmt_rp(saldo_baru)), g.nomor);
  ELSE
    PERFORM kirim_templat(p_id, 'pembayaran_terkonfirmasi', jsonb_build_object('nama', r.nama, 'nomor_transaksi', t.nomor,
      'nominal', fmt_rp(p_nominal), 'saldo', fmt_rp(saldo_baru)), t.nomor);
  END IF;
  IF saldo_lama < r.target_50 AND saldo_baru >= r.target_50 THEN
    BEGIN
      PERFORM kirim_templat(p_id, 'target_50_tercapai', jsonb_build_object('nama', r.nama, 'saldo', fmt_rp(saldo_baru), 'target', fmt_rp(r.target_50)));
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
  END IF;
  PERFORM catat_audit(p_admin, 'konfirmasi_setoran', 'transaksi', t.id, NULL, to_jsonb(t));
  RETURN t;
END $$;
