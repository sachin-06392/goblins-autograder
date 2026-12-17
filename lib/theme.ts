/**
 * The three looks the redesign was explored in. DEFAULT_THEME is what everyone
 * sees; the others stay reachable with ?theme=<name> (remembered per browser),
 * so they can be compared on the live site.
 */
export const THEMES = ["spark", "midnight", "notebook"] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = "spark";

/**
 * Runs before first paint (inlined in <head>), so a chosen theme never flashes
 * the default first. Kept tiny and dependency-free on purpose.
 */
export const themeBootScript = `(function(){try{var ok=${JSON.stringify(THEMES)};var q=new URLSearchParams(location.search).get("theme");if(q==="default"){localStorage.removeItem("theme");return}if(q&&ok.indexOf(q)>=0){localStorage.setItem("theme",q)}var t=localStorage.getItem("theme");if(t&&ok.indexOf(t)>=0){document.documentElement.setAttribute("data-theme",t)}}catch(e){}})();`;
