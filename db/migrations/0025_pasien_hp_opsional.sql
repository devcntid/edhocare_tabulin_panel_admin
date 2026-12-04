-- Portal Pasien /me masks the phone number, so a patient created at first login has a name but no usable phone.
-- The phone is filled when the patient registers in the app (the form asks for it). The CHECK still rejects malformed values.
ALTER TABLE pasien ALTER COLUMN no_hp DROP NOT NULL;
