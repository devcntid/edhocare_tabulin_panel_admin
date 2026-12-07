import { redirect } from "next/navigation";

/** Old address of the form; it is a dialog on the Pendaftaran page now. */
export default function Page() {
  redirect("/pendaftaran");
}
