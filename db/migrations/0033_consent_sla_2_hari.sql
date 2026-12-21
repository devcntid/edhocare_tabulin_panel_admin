-- Jika teks persetujuan aktif masih menjanjikan H+1 (versi sudah dinaikkan admin sebelum 0032),
-- simpan versi baru. Versi lama tidak diubah (append-only).
INSERT INTO teks_persetujuan (versi, paragraf, catatan)
SELECT 'v' || (COALESCE((SELECT max(substring(versi from 2)::int) FROM teks_persetujuan), 0) + 1),
       (SELECT jsonb_agg(
          to_jsonb(CASE WHEN p LIKE '%H+1%' THEN 'Pembayaran dikonfirmasi tim keuangan paling lambat 2 hari kerja setelah bukti lengkap. Dana Persalinan Terkumpul di aplikasi bertambah setelah konfirmasi tersebut.'
               ELSE p END))
          FROM jsonb_array_elements_text(t.paragraf) AS p),
       'SLA konfirmasi PO: paling lambat 2 hari kerja setelah bukti lengkap.'
  FROM teks_persetujuan t
 WHERE t.id = (SELECT max(id) FROM teks_persetujuan)
   AND t.paragraf::text LIKE '%H+1%';
