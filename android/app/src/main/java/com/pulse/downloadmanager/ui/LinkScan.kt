package com.pulse.downloadmanager.ui

/** Maximum number of links taken from one clipboard entry or share intent. */
private const val MAX_LINKS = 50

private val LINK_PATTERN = Regex("""https?://[^\s<>"'`]+""", RegexOption.IGNORE_CASE)

/**
 * Extracts every HTTP(S) link from arbitrary text. Clipboard data often holds
 * one link per line or several links separated by spaces, and share sheets may
 * include a title next to the link. Duplicates are dropped in input order.
 */
fun extractLinks(raw: String): List<String> {
    if (raw.isBlank()) return emptyList()
    val links = LinkedHashSet<String>()
    for (match in LINK_PATTERN.findAll(raw)) {
        val link = cleanLink(match.value)
        if (link.length <= 8) continue
        links.add(link)
        if (links.size >= MAX_LINKS) break
    }
    return links.toList()
}

private fun cleanLink(raw: String): String {
    var end = raw.length
    while (end > 0) {
        val prefix = raw.substring(0, end)
        val ch = raw[end - 1]
        val cut = when (ch) {
            '.', ',', ';', ':', '!', '?', '>', '"', '\'' -> true
            ')' -> prefix.count { it == '(' } < prefix.count { it == ')' }
            ']' -> prefix.count { it == '[' } < prefix.count { it == ']' }
            '}' -> prefix.count { it == '{' } < prefix.count { it == '}' }
            else -> false
        }
        if (!cut) break
        end--
    }
    return raw.substring(0, end)
}
