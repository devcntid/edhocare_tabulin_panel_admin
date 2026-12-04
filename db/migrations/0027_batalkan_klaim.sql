-- The patient may withdraw a proof that still waits for the cashier (wrong photo) and send another one without waiting for a rejection.
ALTER TABLE klaim_pembayaran DROP CONSTRAINT klaim_pembayaran_status_check;
ALTER TABLE klaim_pembayaran ADD CONSTRAINT klaim_pembayaran_status_check
  CHECK (status IN ('menunggu_konfirmasi','dikonfirmasi','ditolak','dibatalkan'));

-- p_no_rm = owner of the token (the claim of another patient is TIDAK_DITEMUKAN, same as ajukan_klaim); p_admin is for a panel caller.
CREATE FUNCTION batalkan_klaim(p_id bigint, p_no_rm text, p_admin bigint) RETURNS klaim_pembayaran LANGUAGE plpgsql AS $$
DECLARE k klaim_pembayaran; r pendaftaran; g tagihan; pemilik text;
BEGIN
  SELECT kp.pendaftaran_id, p.no_rm INTO k.pendaftaran_id, pemilik FROM klaim_pembayaran kp JOIN pendaftaran p ON p.id = kp.pendaftaran_id
    WHERE kp.id = p_id AND p.dihapus_pada IS NULL;
  IF k.pendaftaran_id IS NULL OR (p_no_rm IS NOT NULL AND pemilik IS DISTINCT FROM p_no_rm) THEN
    RAISE EXCEPTION 'TIDAK_DITEMUKAN: klaim' USING ERRCODE = 'P0001';
  END IF;
  r := kunci_pendaftaran(k.pendaftaran_id, ARRAY['aktif']);
  SELECT * INTO k FROM klaim_pembayaran WHERE id = p_id FOR UPDATE;
  IF k.status <> 'menunggu_konfirmasi' THEN RAISE EXCEPTION 'KLAIM_TIDAK_VALID: klaim sudah %', k.status USING ERRCODE = 'P0001'; END IF;
  UPDATE klaim_pembayaran SET status = 'dibatalkan', diputuskan_pada = now(), diputuskan_oleh = p_admin WHERE id = p_id RETURNING * INTO k;
  SELECT * INTO g FROM tagihan WHERE id = k.tagihan_id;
  PERFORM catat_audit(p_admin, 'batalkan_klaim', 'klaim_pembayaran', k.id, NULL, jsonb_build_object('nomor', k.nomor, 'tagihan_id', k.tagihan_id,
    'nominal_transfer', k.nominal_transfer, 'sumber', k.sumber, 'oleh', CASE WHEN p_admin IS NULL THEN 'pasien' ELSE 'admin' END, 'status', k.status));
  RETURN k;
END $$;
