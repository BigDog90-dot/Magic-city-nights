/* Magic City Nights optional Rewards accounts: the one setting shared by index.html, signin.html, profile.html and admin.html.
   HOUSTON: after you deploy workers/rewards (see workers/rewards/README.md), paste its URL between the quotes, e.g.
   "https://mcn-rewards.<your-subdomain>.workers.dev", and commit. While it's blank, Rewards stay on each device exactly as
   before and the sign-in and profile pages say accounts are coming soon. */
/* REWARDS OFF SWITCH (Dec 11, 2026, Houston): Rewards is hidden from the site while this is false. It is the one setting behind
   REWARDS_CONFIG.enabled in index.html and the redirect on signin.html and profile.html. To bring Rewards back, set it to true and
   also update the dates, caps and prize in REWARDS_CONFIG (index.html). */
var ACCOUNTS_CONFIG = { apiUrl: "", rewardsEnabled: false };
