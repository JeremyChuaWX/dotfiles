// Zen preferences, applied on every Zen startup.
// Linked into the Zen profile by macos/zen/setup.sh.
// Prefs listed here override changes made in Zen's settings or about:config
// at the next startup; edit this file instead.
// Note: removing a line here does not reset the pref; reset it in about:config.

// Load chrome/userChrome.css
user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);

// Zen 1.25b creates an invisible "stand-in" window on every Space for Little Zen,
// which makes swiping to a Space with a Zen window bounce to another Zen window.
// https://github.com/zen-browser/desktop/issues/16906 (fixed upstream after 1.25b)
user_pref("zen.widget.macos.activation-stand-in", false);

/** URL BAR ***/
user_pref("zen.urlbar.behavior", "float");
user_pref("zen.urlbar.wait-to-clear", 0);
user_pref("browser.urlbar.suggest.engines", false);

/** TABS & WORKSPACES ***/
user_pref("zen.tabs.select-recently-used-on-close", false);
user_pref("zen.tabs.show-newtab-vertical", false);
user_pref("zen.view.show-newtab-button-top", false);
user_pref("zen.workspaces.separate-essentials", false);
// Only one space is used: no swiping between spaces, no swipe-past-the-edge to create one
user_pref("zen.workspaces.swipe-actions", false);
user_pref("zen.workspaces.swipe-actions.edge-actions", false);

/** THEME ***/
user_pref("zen.theme.accent-color", "#aac7ff");
user_pref("zen.theme.color-prefs.use-workspace-colors", false);

/** SHORTCUTS & PROMPTS ***/
user_pref("zen.keyboard.global-shortcuts.enabled", false);
user_pref("browser.warnOnQuitShortcut", false);
user_pref("browser.aboutConfig.showWarning", false);
user_pref("zen.welcome-screen.seen", true);

/** NEW TAB & STARTUP ***/
user_pref("browser.newtabpage.enabled", false);
user_pref("browser.startup.homepage", "chrome://browser/content/blanktab.html");

/** MEDIA & FORMS ***/
user_pref("media.videocontrols.picture-in-picture.video-toggle.enabled", false);
user_pref("extensions.formautofill.creditCards.enabled", false);

/** FULLSCREEN ***/
// Keep fullscreen video in the current Space instead of creating a new one
user_pref("full-screen-api.macos-native-full-screen", false);
// No "Press Esc to exit" banner, no fullscreen animation
user_pref("full-screen-api.warning.timeout", 0);
user_pref("full-screen-api.transition-duration.enter", "0 0");
user_pref("full-screen-api.transition-duration.leave", "0 0");

/** BROWSING ***/
user_pref("findbar.highlightAll", true);
user_pref("browser.download.open_pdf_attachments_inline", true);
// Show lookalike-character domains as punycode (anti-phishing)
user_pref("network.IDN_show_punycode", true);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("zen.watermark.enabled", false);
