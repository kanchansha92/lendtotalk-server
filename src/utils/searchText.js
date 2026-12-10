// utils/searchText.js
// Turns what someone typed into a safe, case-insensitive "contains" search.
// Every character is matched literally, so ( * + ? [ \ and friends no longer break the
// search with a server error, and patterns that would make the database very slow can't be
// built. Long input is cut to MAX_SEARCH_LENGTH characters.
const MAX_SEARCH_LENGTH = 50;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Clean search text, or '' when there is nothing to search for. */
function toSearchText(raw) {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_SEARCH_LENGTH);
}

/** A literal, case-insensitive RegExp for the text, or null when there is nothing to search for. */
function searchRegex(raw) {
  const text = toSearchText(raw);
  return text ? new RegExp(escapeRegex(text), 'i') : null;
}

module.exports = { MAX_SEARCH_LENGTH, escapeRegex, toSearchText, searchRegex };
