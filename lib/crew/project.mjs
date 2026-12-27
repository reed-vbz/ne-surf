// Public deployment identifiers, never credentials. Changing the Crew database
// requires an explicit review here, even if an environment variable is copied.
export const crewProject = "tpgwadtdosyukxakhjkg";
export const crewOrigin = "https://" + crewProject + ".supabase.co";
export const crewRestUrl = crewOrigin + "/rest/v1";
export const crewIssuer = crewOrigin + "/auth/v1";
