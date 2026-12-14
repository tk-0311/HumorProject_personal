"use server";

import { createClient } from "@/utils/supabase/server";
import { refresh } from "next/cache";
import { cookies } from "next/headers";
import { measurePersonalAction } from "@/lib/telemetry";

export type ProfileState = {
  error: string;
  success: string;
};

async function saveProfileImpl(
  _previousState: ProfileState,
  formData: FormData,
): Promise<ProfileState> {
  void _previousState;

  const firstName = formData.get("first_name");
  const lastName = formData.get("last_name");
  const address = formData.get("address");
  const email = formData.get("email");

  if (
    typeof firstName !== "string" || !firstName.trim() ||
    typeof lastName !== "string" || !lastName.trim() ||
    typeof address !== "string" ||
    typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())
  ) {
    return { error: "Enter your first and last name and a valid email address.", success: "" };
  }

  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: "Please sign in again before saving your profile.", success: "" };
  }

  const { data: savedProfile, error } = await supabase
    .from("profiles")
    .update({
      f_name: firstName.trim(),
      l_name: lastName.trim(),
      address: address.trim() || null,
      email: email.trim(),
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", user.id)
    .select("user_id")
    .maybeSingle();

  if (error || !savedProfile) {
    console.error("Profile save failed:", error?.code ?? "Profile row not found");
    return { error: "Your profile could not be saved. Please try again.", success: "" };
  }

  refresh();
  return { error: "", success: "Profile saved." };
}

export async function saveProfile(previousState: ProfileState, formData: FormData): Promise<ProfileState> {
  return measurePersonalAction('profile.save', () => saveProfileImpl(previousState, formData));
}
