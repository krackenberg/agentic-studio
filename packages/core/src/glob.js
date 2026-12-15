// Minimal glob matching for policy paths and reviewer relevance: `*`, `**`, `**/` and `?`. Case-insensitive.

/** @param {string} value */
function escapeRegex(value) {
  return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

/** @param {string} glob @returns {RegExp} */
export function globToRegex(glob) {
  let result = "^";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        if (glob[index + 1] === "/") {
          index += 1;
          result += "(?:.*/)?";
        } else {
          result += ".*";
        }
      } else {
        result += "[^/]*";
      }
    } else if (character === "?") {
      result += "[^/]";
    } else {
      result += escapeRegex(character);
    }
  }
  return new RegExp(`${result}$`, "i");
}

/** @param {string} path @param {string} pattern */
export function matchesGlob(path, pattern) {
  return globToRegex(pattern).test(path);
}

/** @param {string[]} paths @param {string[]} patterns */
export function anyPathMatches(paths, patterns) {
  return paths.some((path) => patterns.some((pattern) => matchesGlob(path, pattern)));
}
