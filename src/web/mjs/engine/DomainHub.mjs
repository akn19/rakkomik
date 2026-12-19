/*
 * The domain of many websites changes (v6 becomes v7, a new top level domain), and a page of theirs that stays (a hub:
 * luvyaa.co, mycomix.info, ikiru.id, the configuration of shinigami.to, ...) names the current one: it leads there, or its
 * links and text name it. A connector names its hub and the pattern of its domains (`connector.hub`); when it starts, it
 * follows the hub (see Connector.initialize), as the extensions of Keiyoushi do (fetchBaseUrls).
 */

// a hub that does not answer must not hold up the connector
const TIMEOUT = 10000;

/**
 * The domains of a website that a hub names, the most named first (the first named first among equals): the end of the
 * redirect of the hub when it leads to one, otherwise the addresses in its page (links, text, `"host": "..."` of JSON).
 * @param {string} hub the address of the hub
 * @param {RegExp} pattern the origins that are domains of the website (`https://v7.kiryuu.to`), not the hub itself
 * @returns {Promise<string[]>} the origins
 */
export async function domainsOfHub(hub, pattern) {
    const response = await fetch(new Request(hub), { signal: AbortSignal.timeout(TIMEOUT) });
    const end = new URL(response.url || hub).origin;
    if (pattern.test(end)) {
        return [end];
    }
    const text = await response.text();
    const named = [
        ...text.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi),
        ...text.matchAll(/"host"\s*:\s*"([a-z0-9-]+(?:\.[a-z0-9-]+)+)"/gi),
    ].sort((one, other) => one.index - other.index);
    const counts = new Map();
    for (const [, host] of named) {
        const origin = 'https://' + host.toLowerCase();
        if (pattern.test(origin)) {
            counts.set(origin, (counts.get(origin) || 0) + 1);
        }
    }
    // the map keeps the order of the first mention, which the stable sort keeps among equals
    return [...counts.entries()].sort((one, other) => other[1] - one[1]).map(([origin]) => origin);
}

/**
 * Follow the hub of a connector to the current domain of its website. The domain that the connector has stays while the
 * hub names it and it answers (a website may have several, and a connector may prefer one of them); otherwise it moves to
 * the one that the hub names most, when that one answers (a check of Cloudflare is an answer too: the application passes
 * it). Nothing changes when the hub cannot be read.
 * @returns {Promise<string>} the domain of the connector
 */
export async function followHub(connector) {
    const { url: hub, domains: pattern } = connector.hub;
    try {
        const named = await domainsOfHub(hub, pattern);
        if (named.length === 0) {
            return connector.url;
        }
        if (named.includes(connector.url)) {
            // a hub may still name a domain that is gone (its name no longer resolves): the domain stays while it answers
            const answers = await fetch(new Request(connector.url + '/'), {
                signal: AbortSignal.timeout(TIMEOUT),
            }).then(
                () => true,
                () => false,
            );
            if (answers || named.length === 1) {
                return connector.url;
            }
        }
        const candidate = named.find((origin) => origin !== connector.url);
        const response = await fetch(new Request(candidate + '/'), {
            signal: AbortSignal.timeout(TIMEOUT),
        });
        // the end of its own redirects
        const origin = new URL(response.url || candidate).origin;
        if (pattern.test(origin)) {
            console.log(`${connector.label}: ${hub} leads from ${connector.url} to ${origin}`);
            connector.url = origin;
        }
    } catch (error) {
        console.warn(`${connector.label}: the hub ${hub} could not be followed`, error);
    }
    return connector.url;
}
