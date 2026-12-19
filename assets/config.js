// ---------------------------------------------------------------
//  Site configuration — the only file you need to edit.
// ---------------------------------------------------------------
window.APP_CONFIG = {
  // Supabase → Project Settings → Data API
  SUPABASE_URL: "https://wpvuowzullxqkjpcrqyc.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_AqLnoi8hqZEo1y6DVcp3WA_uC_iv68O",   // the "publishable" key. Safe to publish:
                           // it can only call the public functions, and the
                           // admin functions still require the admin secret.
  // This site keeps its data in its own tables (all named ofl_…) with its own
  // admin secret. It never reads or writes the tables of any other site.

  ORGANISER_NAME: "Moonseop (Charlie) Shin, student representative",
  ORGANISER_EMAIL: "",     // shown in the privacy notice and on the thank-you screen
  DELETE_BY: "31 March 2027",
};
