-- Who recorded the patient's consent. App registrations: the patient ticked it in the app. Admin and CSV registrations: staff confirmed the
-- patient read the text. Admin rows must name the admin; the service passes version, time, source and admin explicitly (no implicit "v1, now").
ALTER TABLE pendaftaran ADD COLUMN persetujuan_sumber text NOT NULL DEFAULT 'app' CHECK (persetujuan_sumber IN ('app','admin'));
ALTER TABLE pendaftaran ADD COLUMN persetujuan_admin_id bigint REFERENCES pengguna_admin(id);
ALTER TABLE pendaftaran ADD CONSTRAINT pendaftaran_persetujuan_admin
  CHECK ((persetujuan_sumber = 'admin') = (persetujuan_admin_id IS NOT NULL));
