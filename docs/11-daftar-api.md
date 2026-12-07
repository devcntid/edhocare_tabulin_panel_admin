# 11 – Daftar API Tabulin

Daftar semua endpoint dan fungsinya. Hanya list dan fungsi, bukan spesifikasi lengkap (skema field ada di kode: `app/api/**/route.ts` dan `lib/services/*`; kontrak aplikasi pasien ada di `07-kontrak-data.md`). Per 2026-11-17, **59 endpoint** dalam 4 kelompok.

## Cara membaca

| Kelompok | Autentikasi | Bentuk respons |
|---|---|---|
| **A. Admin** (`/api/...`) | Sesi login (cookie httpOnly). Untuk method selain GET, header `Origin` harus sama dengan host. | Sukses `{"data": ...}`, galat `{"error": {"code","message","fields"}}` |
| **B. Mesin ke mesin** (`/api/integrasi/*`) | `Authorization: Bearer <INTEGRATION_API_KEY>` | Sama dengan A |
| **C. Aplikasi pasien** (`/api/v1/*`) | `Authorization: Bearer <token pasien>` (dari B `token`), kecuali unduhan PDF kuitansi | Respons gaya kontrak, kode galat `VALIDATION_ERROR`, `NOT_FOUND`, `UNAUTHORIZED`, dan seterusnya |
| **D. Berkas** (unduhan) | Sesi admin | File, bukan JSON |

Izin admin (`lib/permissions.ts`):

| Izin | Peran yang boleh |
|---|---|
| `lihat` | super_admin, admin_program, keuangan |
| `verifikasi` | super_admin, admin_program |
| `keuangan` | super_admin, keuangan |
| `kelola_paket`, `kelola_pengguna`, `hapus_data` | super_admin |

---

## A. Admin

### Sesi dan sistem

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| POST | `/api/auth/login` | Login email dan password. Batas 5 gagal per email per 15 menit. | publik |
| POST | `/api/auth/logout` | Hapus cookie sesi. | sesi |
| GET | `/api/health` | Cek aplikasi dan database: `{ ok, migrations, penyimpanan: { berkas_bukti_bytes, jumlah_berkas, batas_pindah_bytes } }`. `penyimpanan` = ukuran tabel bukti bayar (`pg_total_relation_size('klaim_pembayaran')`); di 250 MB berkas dipindah ke object storage. | publik |

### Pendaftaran dan keuangan per pendaftaran

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| GET | `/api/pendaftaran` | Daftar pendaftaran. Query: `q`, `status`, `page`. | lihat |
| POST | `/api/pendaftaran` | Buat pendaftaran oleh petugas (`no_rm`, `nama` dan `no_hp` bila pasien belum punya, `faskes_id`, `cara_persalinan`, `kelas_kamar`, `jenis_rencana` = `minimum` atau `disarankan`, `hpht`, `persetujuan_disetujui: true`, `versi_persetujuan` = versi aktif). No. RM baru membuat data pasien. Persetujuan dicatat dengan sumber `admin` dan id petugas. Model tagihan sama dengan aplikasi (bulanan, tanpa cicilan tetap); status awal `menunggu_verifikasi`. | verifikasi |
| GET | `/api/pendaftaran/{id}` | Detail: ringkasan, tagihan, transaksi, jadwal cicilan, notifikasi, riwayat audit. | lihat |
| POST | `/api/pendaftaran/{id}/setujui` | Setujui pendaftaran (menunggu_verifikasi → **aktif**) dan terbitkan tagihan DP dalam satu transaksi (D1, sejak 0022). DP jatuh tempo = tanggal disetujui + `konfigurasi.hari_tempo_dp` hari (bawaan 7). Notifikasi `pendaftaran_disetujui` dan `tagihan_dp_terbit` (tujuan_ref = nomor tagihan). | verifikasi |
| POST | `/api/pendaftaran/{id}/tolak` | Tolak dengan `alasan`. | verifikasi |
| POST | `/api/pendaftaran/{id}/kedaluwarsa` | Tandai kedaluwarsa. | verifikasi |
| POST | `/api/pendaftaran/{id}/pasang-va` | **Dipensiunkan (0022):** selalu 410 `FITUR_TIDAK_AKTIF`. Setujui sudah menerbitkan DP. Status `va_disiapkan` hanya tersisa di enum untuk data lama (dimigrasi ke `aktif`). | keuangan |
| POST | `/api/pendaftaran/{id}/tagihan` | Terbitkan tagihan bulanan (`periode` YYYY-MM, opsional). | keuangan |
| POST | `/api/pasien` | Tambah pasien dari panel (`no_rm`, `nama` wajib; `no_hp` opsional, dinormalkan oleh `lib/telepon.ts` lalu harus 10 sampai 13 digit). No. RM yang sudah ada ditolak (409 `DUPLIKAT`; pasien yang dinonaktifkan 409 `PASIEN_DIHAPUS`). Tercatat di audit (`buat` pasien, sumber admin). Aturan sama dengan pasien baru di formulir Pendaftaran baru. | verifikasi |
| POST | `/api/pendaftaran/{id}/setoran` | Konfirmasi setoran manual dari transfer bank manual atau tunai yang sudah dicek (`tanggal_bayar`, `nominal`, `kanal_id` wajib, `tagihan_id` opsional). Body JSON, atau `multipart/form-data` dengan field yang sama plus berkas `bukti` opsional (gambar JPG atau PNG, maks 2 MB; aturan sama dengan bukti klaim, `periksaBerkas`) yang disimpan bersama setoran di `bukti_setoran` (lihat `GET /api/transaksi/{id}/bukti-transfer`). `kanal_id` harus metode aktif berjenis `transfer_manual` atau `tunai`, selain itu ditolak (409 `METODE_TIDAK_VALID`); metode tercatat di transaksi. Tanggal bayar hari ini atau sebelumnya (D2; tanggal setelah hari ini 409 `TANGGAL_TIDAK_VALID`), nominal tidak boleh kurang dari tagihan. Tagihan yang masih menunggu pembayaran gateway tetap bisa dikonfirmasi manual: pembayaran gateway yang menunggu ditutup (`kedaluwarsa`), dan bila pasien tetap membayarnya, callback gateway mencatatnya sebagai setoran tambahan. Definisi akhir fungsi ada di migrasi 0030. Menambah saldo, melunasi tagihan (bukti klaim yang menunggu menjadi `dikonfirmasi`), mengirim notifikasi (`tagihan_lunas` bila melunasi tagihan, `pembayaran_terkonfirmasi` untuk setoran tanpa tagihan). | keuangan |
| POST | `/api/pendaftaran/{id}/selesai` | Tandai program selesai. | keuangan |
| POST | `/api/tagihan/{id}/pengingat` | Kirim pengingat tagihan (notifikasi dari templat). | keuangan |
| POST | `/api/tagihan/{id}/lunas` | **Tandai lunas** satu tagihan: `{ kanal_id, tanggal_bayar, nominal? }` (nominal bawaan = nominal tagihan). Memanggil `konfirmasi_setoran`: tanggal ≤ hari ini (D2), metode aktif `transfer_manual`/`tunai`, bukti yang menunggu ikut `dikonfirmasi`. 404 bila tagihan tidak ada. | keuangan |
| POST | `/api/tagihan/{id}/bukti` | **Input bukti** oleh admin (multipart): `sumber` = `whatsapp` (wajib `file_bukti` gambar JPG/PNG ≤2 MB dan `nama_pengirim`) atau `kasir` (tanpa foto), `tanggal_transfer` (≤ hari ini), `catatan` opsional. Aturan sama dengan E-13 (satu bukti menunggu per tagihan, tagihan belum lunas). Bukti masuk antrean Konfirmasi setoran. | keuangan |
| POST | `/api/transaksi/{id}/koreksi` | Koreksi transaksi dengan `alasan` (buku besar append-only: dibuat baris koreksi, bukan ubah). | keuangan |

### Bukti bayar (klaim; fitur K9, hidup sejak 0022)

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| POST | `/api/klaim/{id}/tolak` | Tolak bukti dengan `alasan` (wajib). Pasien diberi notifikasi `klaim_ditolak` yang memuat alasan; alasan juga tampil di `pembayaran.pesan_status` dan `klaim_terakhir`. | keuangan |
| GET | `/api/rekening` | Rekening tujuan transfer (baris instruksi pertama metode `transfer_bank_manual` yang berisi nomor) dan riwayat perubahannya dari `audit_log`. | lihat |
| PATCH | `/api/rekening` | Ubah rekening tujuan: `{ nama_bank, nomor_rekening (6–20 digit), nama_rekening, catatan (wajib) }`. Sebelum/sesudah + catatan dicatat di `audit_log` (aksi `ubah_rekening`). Selama nomor kosong, metode transfer tidak muncul di `pembayaran.metode[]`. | keuangan |

### Data master dan aturan

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| POST | `/api/master/{jenis}` | Tambah cara persalinan (`jenis=cara`) atau kelas kamar (`jenis=kelas`, dengan `tier` dan `setoran_min_bulanan`), plus `harga` per faskes. | kelola_paket |
| PATCH | `/api/master/paket` | Ubah tarif total satu paket (`cara_id`, `kelas_id`, `harga` = `{faskes_id: tarif}`) di tiap faskes aktif, atau `harga: null` untuk menghapus tarif paket sehingga tarif kembali dihitung dari harga cara + harga kelas. Tarif paket (tabel `harga_paket`, BRD) didahulukan di katalog (E-02) dan simulasi (E-03); pendaftaran yang sudah ada menyimpan tarifnya sendiri. Tercatat di audit log. Halaman panel: Tarif paket. | kelola_paket |
| PATCH | `/api/master/{jenis}/{id}` | Ubah nama, tier, setoran minimum, `aktif`, atau harga per faskes. | kelola_paket |
| POST | `/api/faskes` | Tambah faskes (`kode`, `nama`, alamat, telepon, email). | kelola_paket |
| PATCH | `/api/faskes/{id}` | Ubah data faskes atau nonaktifkan (kode tidak bisa diubah). | kelola_paket |
| PATCH | `/api/konfigurasi/{kunci}` | Ubah satu aturan angka dalam rentang yang diizinkan: `dp_persen`, `target_persen`, `milestone_minggu`, `hpl_minggu`, `batas_usia_kehamilan_hari`, `hari_jatuh_tempo`, `hari_tempo_dp` (Jatuh tempo DP, 1–30 hari setelah disetujui), `toleransi_hari`, `fitur_klaim_aktif`. | kelola_paket |
| GET | `/api/persetujuan` | Teks persetujuan aktif (`versi`, `paragraf[]`) dan riwayat versi. | lihat |
| PATCH | `/api/persetujuan` | Simpan teks persetujuan baru: `paragraf[]` (min 1, maks 30, tiap paragraf maks 2000 karakter) dan `catatan` wajib. Membuat versi berikutnya (v1, v2, ...) di tabel `teks_persetujuan` (append-only) dan audit `ubah_persetujuan`. Teks yang sama dengan versi aktif ditolak 422. E-01 langsung menyajikan versi baru; E-04 dengan versi lama dapat 409 `VERSI_PERSETUJUAN_BERUBAH`. Halaman panel: Teks persetujuan. | kelola_paket |

### Pembayaran dan notifikasi

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| POST | `/api/pembayaran/kanal` | Tambah metode pembayaran (`kode`, `nama`, `deskripsi`, `jenis`: `va`, `transfer_manual`, atau `tunai`; bawaan `va`). Metode baru nonaktif. | keuangan |
| PATCH | `/api/pembayaran/kanal/{id}` | Ubah nama, deskripsi, `jenis`, atau `aktif`. | keuangan |
| POST | `/api/pembayaran/kanal/urutan` | Simpan urutan hasil seret: `ids` = semua id metode, dari atas ke bawah. Urutan dipakai panel, aplikasi peserta, dan `GET /api/integrasi/instruksi`. | keuangan |
| POST | `/api/pembayaran/instruksi/urutan` | Simpan urutan instruksi satu metode: `kanal_id` dan `ids` = semua id instruksi metode itu, dari atas ke bawah. | keuangan |
| GET / PUT / DELETE | `/api/pembayaran/kanal/{id}/logo` | Gambar metode (PNG, JPG, WebP, maks 512 KB; PUT multipart field `file`). Hanya untuk panel admin, belum dikirim ke aplikasi peserta. | lihat / keuangan |
| POST | `/api/pembayaran/instruksi` | Tambah instruksi pembayaran (bank, rekening, langkah). | keuangan |
| PATCH | `/api/pembayaran/instruksi/{id}` | Ubah instruksi. | keuangan |
| PATCH | `/api/templat/{kode}` | Ubah templat notifikasi (nama, kategori, judul, isi, `aktif`). | verifikasi |

### Pengguna

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| GET | `/api/pengguna` | Daftar pengguna admin. | kelola_pengguna |
| POST | `/api/pengguna` | Buat pengguna (email, nama, peran, password minimal 10 karakter). | kelola_pengguna |
| PATCH | `/api/pengguna/{id}` | Aktif/nonaktifkan atau ganti password. | kelola_pengguna |

### Hapus

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| DELETE | `/api/hapus/{entitas}/{id}` | Hapus data yang belum dipakai. `entitas`: `pengguna`, `templat`, `kanal`, `instruksi`, `faskes`, `cara`, `kelas`. Jika sudah dipakai, ditolak dan data cukup dinonaktifkan. Izin dicek per entitas di dalam fungsi. | sesuai entitas |
| DELETE | `/api/hapus/soft/{entitas}/{id}` | Soft delete `pendaftaran` (id) atau `pasien` (no_rm). Body `{alasan}` wajib. Data disembunyikan dari panel, aplikasi pasien, dan semua tulis (setoran, koreksi, VA); tidak ada baris yang dihapus, ledger tidak berubah. Pasien hanya bisa dihapus jika tidak punya pendaftaran. Satu transaksi tidak dihapus, dibatalkan lewat koreksi. Tercatat di audit log (`hapus_soft`). | hapus_data |
| POST | `/api/hapus/soft/{entitas}/{id}/pulihkan` | Pulihkan data yang di-soft delete (halaman panel: Data terhapus). Pendaftaran tidak bisa dipulihkan jika pasiennya masih terhapus atau pasien sudah punya pendaftaran berjalan lain. | hapus_data |

### Ekspor dan impor

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| GET | `/api/ekspor/{dataset}` | Unduh daftar sebagai CSV atau PDF. Query: `format=csv\|pdf`, `q`, dan filter halaman (`status`, `jenis`, `kategori`, `hasil`). `dataset`: `pendaftaran`, `pasien`, `tagihan`, `setoran`, `jadwal-cicilan`, `notifikasi`, `log-api`, `audit`. Maksimal 10.000 baris, tiap ekspor dicatat di audit log. | lihat (`audit`: kelola_pengguna) |
| GET | `/api/impor/pendaftaran/templat` | Unduh templat CSV impor. | verifikasi |
| POST | `/api/impor/pendaftaran` | Impor pendaftaran dari CSV (multipart `file`, `periksa=1` untuk hanya memeriksa, `versi_persetujuan` = versi yang dikonfirmasi untuk seluruh file; wajib saat menyimpan). Kolom: `no_rm, nama, no_hp, kode_faskes, cara_persalinan, kelas_kamar, jenis_rencana, hpht`. Setiap baris mendapat catatan persetujuan yang sama. Semua baris disimpan atau tidak sama sekali. Maksimal 500 baris, 1 MB. | verifikasi |

---

## B. Mesin ke mesin (kunci API)

| Method | Path | Fungsi |
|---|---|---|
| POST | `/api/v1/session` | Tukar token login Portal Pasien (`Authorization: Bearer <accessToken Portal>`) dengan token pasien Tabulin (24 jam). Panel memanggil `GET {PORTAL_PASIEN_BASE_URL}/me` sekali; No. RM diambil dari jawaban itu (semua `linkedHospitals[].medicalRecordNumber` yang terisi harus satu nilai yang sama), body diabaikan. Pasien baru dibuat dari data `/me` (nama; nomor HP hanya bila tidak tersensor, selain itu kosong dan diisi saat pendaftaran); pasien yang ada tidak diubah. Balasan 200/201: `{access_token, token_type, expires_in, dibuat}`. Error: 401 `TOKEN_PORTAL_TIDAK_VALID`, 403 `RM_TIDAK_TERHUBUNG`, 409 `RM_GANDA` / `PASIEN_DIHAPUS`, 422 `PROFIL_TIDAK_LENGKAP`, 429 `TERLALU_BANYAK` (20 per IP, 10 per uid per jam), 503 `PORTAL_TIDAK_TERSEDIA` / `TIDAK_DIKONFIGURASI`. Env: `PORTAL_PASIEN_BASE_URL`. Menggantikan `/api/integrasi/token` dan `/api/integrasi/sinkron-pasien` (dihapus). |
| POST | `/api/integrasi/setoran` | Terima setoran dari bank atau aplikasi (`no_va`, `referensi`, `tanggal_bayar`, `nominal`, `nomor_tagihan` opsional). Idempotent pada `referensi`. Tiap panggilan dicatat di log setoran API. Jalan masuk setoran dari bank atau aplikasi. **Mati (404) kecuali `TABULIN_GATEWAY_AKTIF=1`** (jalur VA lama; MVP transfer dan tunai tidak memakainya). |
| POST | `/api/integrasi/midtrans` | Notifikasi pembayaran Midtrans Sandbox. Tanpa Bearer dan tanpa tanda tangan: hanya `order_id` dibaca dari body, lalu status dan nominal ditanyakan ulang ke Midtrans dengan server key, jadi isi notifikasi tidak dipercaya. Settlement menambah saldo lewat fungsi setoran yang sama (idempotent pada `order_id`), tercatat di log setoran API. Balasan: 200 `{order_id, status}` (`menunggu`, `berhasil`, `gagal`, `kedaluwarsa`); 401 bila `order_id` tidak ada; 404 `TIDAK_DITEMUKAN` bila Midtrans atau panel tidak mengenal pesanannya; 422 `NOMINAL_TIDAK_SESUAI`; 502 `GATEWAY_GAGAL`. Setiap penolakan dicatat di log setoran API. |
| POST | `/api/integrasi/faspay` | Webhook dari payment gateway Faspay (pay-gate). Header `X-Gateway-Timestamp` (detik epoch, selisih maksimal 300 detik) dan `X-Gateway-Signature` = `v1=` + hex HMAC-SHA256(`FASPAY_WEBHOOK_SECRET`, `<timestamp>.<body mentah>`); diperiksa bila `FASPAY_WEBHOOK_SECRET` diisi. Body minimal `{ "event_type": "...", "transaction": { "transaction_id", "merchant_reference" } }`. Isinya hanya petunjuk: transaksi dibaca ulang lewat `GET /v1/transactions/{id}`, dan hanya status `SUCCEEDED` yang menambah saldo (idempotent pada `merchant_reference`). Pengiriman minimal sekali, jadi kiriman ulang aman (hasilnya `duplikat` di log setoran API). Balasan: 200 `{order_id, status}`; 401 tanda tangan atau waktu tidak valid; 404 `TIDAK_DITEMUKAN` bila pesanan tidak dikenal; 422 isi tidak dikenali atau `NOMINAL_TIDAK_SESUAI`; 502 gateway tidak terbaca. |
| GET | `/api/integrasi/instruksi` | Instruksi pembayaran yang aktif untuk ditampilkan di aplikasi. |

### Catatan uji payment gateway (per 2026-11-20)

Webhook produksi: `https://edhocare-tabulin-panel-admin.vercel.app/api/integrasi/faspay`. Pay-gate yang dipanggil Tabulin: `https://pay-gate-orpin.vercel.app` (`POST /v1/oauth/token`, `POST /v1/transactions`, `GET /v1/transactions/{id}`).

Sudah teruji: webhook produksi (`GET` 405; tanda tangan salah 401; tanda tangan benar dengan pesanan fiktif 404 `TIDAK_DITEMUKAN`), koneksi ke pay-gate (`/health` dan token 200), dan alur Midtrans sampai lunas di lokal (kiriman ulang menghasilkan `duplikat`, saldo tidak ganda).

Belum teruji dan masalah yang diketahui:
1. **Route kanal belum ada.** Checkout `kanal` `bca_va` (kode 702) dijawab `409 KANAL_TIDAK_TERSEDIA`. Per 19 Nov hanya OVO (812) yang punya route untuk Tabulin. Kanal yang dipakai Tabulin (21): VA 402, 408, 702, 708, 718, 723, 800, 801, 802, 818, 825, 837; QRIS 711, 836; e-wallet 302, 713, 716, 812, 844; retail 706, 707.
2. **Pendaftaran URL webhook di pay-gate dan kecocokan rahasia penanda tangan belum terkonfirmasi.** Sisi Tabulin sudah cocok (rahasia produksi sama dengan lokal).
3. **Satu URL callback untuk banyak lingkungan.** Pesanan dari DB lokal tetap dikirimi callback ke URL yang terdaftar (produksi), yang tidak mengenalnya dan menjawab 404 `PESANAN_TIDAK_DIKENAL` (terjadi pada Midtrans, 20 Nov). Uji alur lengkap dari produksi, atau pisahkan URL.
4. **404 untuk pesanan tak dikenal disengaja** (tidak ada kredit), tapi gateway yang menganggap non-2xx sebagai gagal akan mengirim ulang.
5. **Kanal Faspay tersembunyi** sampai keuangan mengaktifkannya di halaman Metode pembayaran. Status di DB produksi belum diperiksa.
6. **Jejak uji di log setoran API produksi:** `CEK-WEBHOOK-TIDAK-ADA` (tes tanda tangan) dan `INV-0004-03-cfc050a9`, `INV-0004-03-cd1208d6` (Midtrans dari lingkungan lain). Bukan pembayaran nyata.
7. **Lingkup:** payment gateway belum ada di Kontrak Data v0.1 (`07-kontrak-data.md`) dan masih tertulis di luar lingkup di `06-design-v3.md`; checkout dan penerima webhook adalah perluasan sandbox yang belum dikonfirmasi pemilik produk.

---

## C. Aplikasi pasien (`/api/v1`)

Kode E-xx mengikuti kontrak. Daftar memakai paginasi cursor (`limit` 1–50, `cursor`).

| Kode | Method | Path | Fungsi |
|---|---|---|---|
| E-01 | GET | `/api/v1/program` | Info program dan konfigurasi (termasuk saklar `fitur_klaim_aktif`, batas bukti `ukuran_maks_bukti_mb`=2 dan `tipe_bukti_diizinkan`=JPG/PNG, daftar bank lama). `kanal_pembayaran[]` per kanal: `kode_kanal`, `nama_kanal`, `langkah_kanal`, `nama_bank`, `nama_rekening`, `nomor_rekening` (diisi di halaman Pembayaran panel; `null` untuk kanal tanpa rekening, mis. tunai). Tambahan 0022: `metode_pembayaran` = bentuk yang sama dengan `pembayaran.metode[]` untuk layar Instruksi saat tidak ada tagihan aktif (`nominal` null, metode tunai tanpa baris nomor tagihan). |
| E-02 | GET | `/api/v1/packages` | Katalog paket dan tarif per faskes. Query: `kode_faskes`. |
| E-03 | POST | `/api/v1/simulations` | Simulasi tabungan dari pilihan paket dan HPHT (DP, target, saran setoran). |
| E-04 | POST | `/api/v1/enrollments` | Pasien mendaftar program. Mendukung `Idempotency-Key`. Wajib persetujuan dengan versi teks terbaru. |
| E-05 | GET | `/api/v1/enrollments/me` | Status pendaftaran, rencana, dan profil milik pasien. `jumlah_notifikasi_belum_dibaca` = jumlah notifikasi belum dibaca (untuk lonceng). `tagihan_aktif` membawa blok `pembayaran` (lihat di bawah). `bank_va`/`no_va` tetap dikirim untuk klien lama (null untuk pendaftaran baru). |
| E-06 | GET | `/api/v1/bills` | Daftar tagihan. Query: `kelompok=aktif\|riwayat\|semua`. Tiap item membawa blok `pembayaran`. |
| E-07 | GET | `/api/v1/bills/{id}` | Detail satu tagihan, termasuk klaim terkait dan blok `pembayaran`. |
| - | POST | `/api/v1/bills/{id}/checkout` | **Nonaktif untuk MVP (0022): 410 `FITUR_TIDAK_AKTIF` kecuali env `TABULIN_GATEWAY_AKTIF=1`.** Webhook gateway tetap menerima callback. **Di luar kontrak** (tanpa kode E-xx). `{id}` adalah nomor tagihan, mis. `INV-0004-03`. Tagihan harus milik pasien, belum lunas (409 `TAGIHAN_SUDAH_LUNAS`), pendaftaran aktif. Dua jalur menurut body. **Midtrans Sandbox** (bawaan): `{ "bank": "bca" }` (`bank` opsional) membuat VA. Bila `MIDTRANS_VA_PREFIX` diisi dan VA pasien berawalan itu (awalan + 11 digit), Midtrans memakai nomor VA pasien itu untuk setiap tagihan; selama pembayaran sebelumnya masih menunggu, checkout ditolak (409 `PEMBAYARAN_MENUNGGU`); yang sudah kedaluwarsa atau gagal tidak menghalangi. **Faspay lewat gateway**: `{ "kanal": "<kode metode>" }`; metode harus aktif dan punya `metode_gateway`. Tabulin memanggil `POST /v1/transactions` di pay-gate dengan `merchant_reference` = `<nomor tagihan>-<8 hex>`. Respons berisi `instruksi_pembayaran` apa adanya dari gateway (`type`, `virtual_account_no`, `payment_code`, `qr_url`, `redirect_url`, `expires_at`; yang tidak berlaku untuk kanal itu bernilai `null`). `nomor_va` terisi dari `virtual_account_no` untuk kanal VA dan kosong untuk e-wallet, QRIS, dan retail (e-wallet memakai `redirect_url`). Kanal yang belum punya route di gateway dijawab `409 KANAL_TIDAK_TERSEDIA` (dari `ROUTE_NOT_AUTHORIZED` gateway). Pembayaran Faspay yang masih terbuka untuk tagihan dan metode yang sama dikembalikan lagi, bukan dibuat ulang. |
| E-08 | GET | `/api/v1/ledger` | Riwayat transaksi (buku besar). Query: `jenis_transaksi`, `bulan` (YYYY-MM). |
| E-09 | GET | `/api/v1/receipt` | Data kuitansi satu transaksi (`id_transaksi`) beserta tautan PDF bertanda tangan (berlaku 15 menit). |
| (E-09) | GET | `/api/v1/receipt/{id}/pdf?token=` | Unduh PDF kuitansi. Diizinkan oleh token di URL, tanpa Bearer. |
| E-10 | POST | `/api/v1/devices` | Daftarkan perangkat untuk notifikasi (`token_fcm`, `platform`, `id_perangkat`). |
| E-11 | GET | `/api/v1/notifications` | Daftar notifikasi dan jumlah yang belum dibaca. |
| E-12 | PATCH | `/api/v1/notifications` | Tandai dibaca: `id_notifikasi` (daftar) atau `semua: true`. |
| E-13 | POST | `/api/v1/payment-claims` | Kirim bukti bayar (multipart): `id_tagihan`, `kode_metode` (bawaan `transfer_bank_manual`; harus metode di `pembayaran.metode[]` yang `bukti` tidak null), isian sesuai `bukti.isian` (`nama_pengirim`, `tanggal_transfer` ≤ hari ini), `file_bukti` (gambar JPG/PNG, maks 2 MB, dicek tanda berkas). `bank_asal` dan `nominal_transfer` opsional (nominal bawaan = nominal tagihan). Mendukung `Idempotency-Key`. Tagihan harus milik pasien pemilik token (selain itu 404) dan belum lunas (409 `TAGIHAN_SUDAH_LUNAS`); satu bukti menunggu per tagihan (409 `KLAIM_SUDAH_ADA`); maks 5 unggahan per pasien per jam (429 `BATAS_UNGGAH`). Galat berkas: 415 `TIPE_BERKAS_TIDAK_DIDUKUNG`, 413 `BERKAS_TERLALU_BESAR`; isian kosong: 422 `VALIDATION_ERROR` dengan `fields`. Respons menambah `sumber`, `kode_metode`. Tidak mengubah saldo. **Butuh `fitur_klaim_aktif`=1** (bawaan sejak 0022), jika mati 403 `FITUR_TIDAK_AKTIF`. |
| E-14 | DELETE | `/api/v1/devices/{id}` | Lepas perangkat. |
| E-15 | GET | `/api/v1/payment-claims` | Daftar klaim milik pasien. Query: `id_tagihan`, `status_klaim`. **Butuh `fitur_klaim_aktif`=1.** |
| E-16 | POST | `/api/v1/payment-claims/{id_klaim}/cancel` | Pasien menarik bukti yang masih menunggu konfirmasi, lalu boleh mengirim bukti baru. Status klaim `dibatalkan`; tidak dihitung batas 5 per jam. |

### Blok `pembayaran` (E-06 item, E-07, E-05 `tagihan_aktif`)

Dibangun saat menjawab dari metode **aktif** + instruksinya + tagihan + bukti terakhir (`lib/services/pembayaran.ts`). Aplikasi hanya merender.

```json
"pembayaran": {
  "status": "belum_dibayar | menunggu_konfirmasi | ditolak | lunas | lewat_jatuh_tempo",
  "dapat_dibayar": true,
  "pesan_status": { "nada": "info | sukses | bahaya", "teks": "Belum ada pembayaran untuk tagihan ini." },
  "metode": [
    { "kode": "transfer_bank_manual", "jenis": "transfer", "nama": "Transfer bank", "nominal": 3000000,
      "detail": [ { "label": "Bank", "nilai": "…", "salin": false }, { "label": "No. rekening", "nilai": "…", "salin": true }, { "label": "a.n.", "nilai": "…", "salin": false } ],
      "catatan": "Transfer dari ATM, mobile banking, atau teller. …", "langkah": [], "tautan_bayar": null,
      "bukti": { "wajib": true, "tipe": ["image/jpeg", "image/png"], "maks_kb": 2048, "isian": ["nama_pengirim", "tanggal_transfer"] } },
    { "kode": "tunai", "jenis": "tunai", "nama": "Tunai di kasir RS", "nominal": 3000000,
      "detail": [ { "label": "Nomor tagihan", "nilai": "INV-0002-01", "salin": true, "utama": true } ],
      "catatan": "Tunjukkan nomor tagihan ini di kasir RS; …", "langkah": [], "tautan_bayar": null, "bukti": null }
  ],
  "klaim_terakhir": { "status": "ditolak", "nama_pengirim": "…", "tanggal_transfer": "2026-12-03", "dikirim_pada": "2026-12-03T02:12:00.000Z", "alasan_penolakan": "Foto bukti tidak terbaca" }
}
```

- Transfer tidak dikirim selama nomor rekening kosong. VA (`bca_va`) dikirim hanya bila metode itu aktif dan pendaftaran punya `no_va` (`jenis: "va"`, baris `No. VA`, `langkah` dari instruksi). Metode gateway disembunyikan.
- `status`: `lunas` bila tagihan lunas; `menunggu_konfirmasi` bila ada bukti menunggu; `ditolak` bila bukti terakhir ditolak; lalu `lewat_jatuh_tempo` / `belum_dibayar`. `dapat_dibayar` false saat lunas, menunggu konfirmasi, atau pendaftaran tidak aktif.
- `dikirim_pada` berformat ISO UTC (`…Z`).

---

## D. Berkas untuk admin

| Method | Path | Fungsi | Izin |
|---|---|---|---|
| GET | `/api/klaim/{id}/berkas` | Lihat bukti bayar (inline, `CSP: sandbox`, nosniff). `Cache-Control: private, max-age=86400, immutable` + `ETag` (isi per id tidak pernah berubah; `If-None-Match` → 304). Bukti tunai di kasir tanpa foto → 404. Akses lewat `lib/services/berkas.ts`. | lihat |
| GET | `/api/transaksi/{id}/bukti` | Unduh PDF kuitansi satu transaksi. | lihat |
| GET | `/api/transaksi/{id}/bukti-transfer` | Lihat bukti transfer yang dilampirkan admin saat konfirmasi setoran manual (inline, sandbox). 404 bila tidak ada lampiran. | lihat |

---

## Catatan

- Setoran masuk lewat tiga jalur: `POST /api/integrasi/setoran`, notifikasi gateway `POST /api/integrasi/midtrans`, atau konfirmasi manual keuangan `POST /api/tagihan/{id}/lunas` / `POST /api/pendaftaran/{id}/setoran` (tanggal ≤ hari ini). Admin selain itu hanya mengoreksi, dan data pasien tidak bisa diubah dari panel.
- Klaim (E-13, E-15) tidak pernah mengubah saldo. Saldo hanya bertambah saat setoran sungguhan masuk, dan klaim otomatis menjadi `dikonfirmasi`.
- Halaman panel (bukan API) ada di `app/(panel)/`; aturan halaman daftar di `08-standar-halaman.md`.
- Cara menambah endpoint baru: bungkus dengan `handler(aksi, fn)` (`lib/api.ts`) untuk admin, `appHandler` (`lib/app-api.ts`) untuk aplikasi pasien.
