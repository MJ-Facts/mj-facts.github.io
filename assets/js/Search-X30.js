/**
 * Search-X30 – Professional client-side document search
 * Version 1.2.1
 *
 * Architecture
 * ------------
 * - Inverted index built once from document fields (title, URL/slug, description)
 * - BM25 ranking with configurable field weights (title ≫ description)
 * - English stemming + stop-word filtering + singular/plural expansion
 * - Conservative synonym / query expansion (tech + legal / case vocabulary)
 * - High-value brand / product / service + domain entity boosts (especially in descriptions)
 * - Exact phrase detection and proximity bonuses
 * - Bounded fuzzy matching (edit distance) only for unmatched terms
 * - Snippet generation around the strongest match; titles never highlighted
 * - Result cache, quality gates, zero external dependencies
 *
 * Designed for Bootstrap Studio / Bootstrap 5 modal integration.
 * Fully offline. Works with window.documents / window.SearchX20Documents / window.SearchX10Documents
 * or documents registered via SearchX30.addDocument().
 */
(function () {
  'use strict';

  // ===========================================================================
  // Configuration
  // ===========================================================================
  var CONFIG = {
    version: '1.2.1',

    maxResults: 15,
    minQueryLength: 1,

    // BM25 parameters (standard Okapi defaults work well for short web docs)
    k1: 1.35,
    b: 0.70,

    // Field weights (applied after BM25 term score)
    // Description raised so product/brand mentions inside body text matter more
    fieldWeights: {
      title: 7.0,
      href: 2.0,
      description: 1.0
    },

    // Absolute score / coverage gates (tuned for precision over recall)
    minScore: 2.6,
    minCoverage: 0.45,         // fraction of content-bearing query terms that must match
    requireTitleOrPhrase: false, // set true for ultra-strict multi-term queries

    // Very common modifiers – useful for ranking but should not dominate coverage
    weakQueryTerms: {
      best:1, top:1, good:1, great:1, free:1, new:1, easy:1, simple:1,
      complete:1, guide:1, tips:1, help:1, review:1, reviews:1,
      how:1, what:1, why:1, when:1, where:1, which:1,
      inside:1, look:1, real:1, story:1, truth:1, facts:1, overview:1,
      detailed:1, critical:1, analysis:1, explained:1, update:1, updates:1
    },

    // High-value brands, products, services & platforms.
    // These receive a strong multiplier (especially when found in the description)
    // so that a mention of "YouTube", "Chrome", "Photoshop" etc. ranks far above
    // generic vocabulary. Keys are normalised / stemmed forms.
    highValueTerms: {
      // Minimal media / platform terms that appear in the articles
      youtube:1, youtub:1, facebook:1, twitter:1, x:1, google:1,
      instagram:1, reddit:1,

      // ---- Domain entities (MJ Facts corpus) ----
      // Key cases / years
      chandler:1, jordie:1, jordan:1, "1993":1, "2005":1, "2013":1, "2014":1,
      // Accusers / civil plaintiffs
      robson:1, wade:1, safechuck:1, jimmy:1, james:1, arvizo:1, gavin:1,
      // Key figures
      dimond:1, diane:1, sneddon:1, mesereau:1, cochran:1, johnnie:1,
      sawyer:1, lisa:1, marie:1, presley:1, schwartz:1, dave:1,
      gardner:1, lanning:1, staikos:1, norma:1, bhatti:1, omer:1,
      gutierrez:1, victor:1, anka:1, paul:1, fischer:1, mary:1,
      hughes:1, geraldine:1, newtron:1, newt:1, spence:1, jonathan:1,
      // Places / evidence
      neverland:1, ranch:1, bedroom:1, sleepover:1, sleepovers:1,
      // Legal / process terms
      settlement:1, lawsuit:1, allegation:1, allegations:1, molestation:1,
      testimony:1, transcript:1, probate:1, estate:1, subpoena:1,
      complaint:1, filing:1, filings:1, discovery:1, estoppel:1,
      // Media / narratives
      radar:1, primetime:1, gq:1, cult:1, conspiracy:1, denial:1,
      intimidation:1, harassment:1, fandom:1, fans:1
    },

    // Multiplier applied to any BM25 contribution from a high-value term
    brandBoost: 2.6,
    // Extra multiplier specifically for high-value terms found in the description
    // (so a brand mention in body text outranks generic description words)
    descriptionBrandBoost: 1.85,

    // Phrase & proximity
    phraseBonus: 20,           // contiguous multi-word phrase in any field
    fullPhraseBonus: 36,       // entire query as phrase
    proximityWindow: 8,        // tokens; closer matches get a small bonus
    proximityBonus: 4,

    // Fuzzy (only applied to terms that have zero exact hits)
    // Uses Damerau-Levenshtein (insert, delete, substitute, transpose)
    fuzzyEnabled: true,
    fuzzyMaxEdits: function (len) {
      if (len < 4) return 0;   // very short terms stay exact-only
      if (len < 6) return 1;   // e.g. wifi typos: wifi
      if (len < 9) return 2;   // e.g. windows → winodws, touchpad → touhpad
      if (len < 13) return 3;
      return 4;
    },
    fuzzyWeight: 0.4,          // fraction of the normal BM25 contribution

    // Snippet presentation
    maxSnippetLength: 260,
    snippetContext: 80,

    // Cache
    cacheSize: 50,

    // Stop words (filtered from ranking terms; still usable in phrases)
    stopWords: {
      a:1, an:1, and:1, are:1, as:1, at:1, be:1, been:1, but:1, by:1,
      for:1, from:1, had:1, has:1, have:1, he:1, her:1, his:1, how:1,
      i:1, if:1, in:1, into:1, is:1, it:1, its:1, me:1, my:1,
      of:1, on:1, or:1, our:1, out:1, she:1, so:1,
      that:1, the:1, their:1, them:1, there:1, these:1, they:1, this:1, to:1,
      was:1, we:1, were:1, what:1, when:1, where:1, which:1, who:1, why:1,
      will:1, with:1, you:1, your:1, can:1, do:1, does:1, did:1, just:1,
      about:1, into:1, also:1, than:1, then:1, too:1, very:1, only:1
    },

    // Character replacements after lower-casing + diacritic strip
    characterReplacements: {
      'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'ł': 'l',
      'đ': 'd', 'ð': 'd', 'þ': 'th', 'ß': 'ss'
    },

    // Domain synonym groups (conservative). Keys are stems; values are alternate stems.
    // Expansion is one-way into the query so documents containing either form match.
    synonyms: {
      // Domain (MJ Facts) – conservative legal / case expansions
      lawsuit: ["suit", "case", "claim"],
      suit: ["lawsuit", "case"],
      allegation: ["claim", "accusation", "allegations"],
      allegations: ["allegation", "claim", "claims"],
      claim: ["allegation", "lawsuit"],
      claims: ["allegations", "claim"],
      settlement: ["payout", "agreement"],
      payout: ["settlement"],
      molestation: ["abuse", "assault"],
      abuse: ["molestation"],
      testimony: ["statement", "account", "interview"],
      transcript: ["interview", "testimony"],
      sleepover: ["sleepovers", "overnight"],
      sleepovers: ["sleepover", "overnight"],
      neverland: ["ranch"],
      ranch: ["neverland"],
      chandler: ["jordie", "jordan"],
      jordie: ["chandler", "jordan"],
      jordan: ["chandler", "jordie"],
      jordy: ["chandler", "jordie"],
      david: ["dave"],
      robson: ["wade"],
      wade: ["robson"],
      safechuck: ["jimmy", "james"],
      jimmy: ["safechuck", "james"],
      james: ["safechuck", "jimmy"],
      arvizo: ["gavin"],
      gavin: ["arvizo"],
      sneddon: ["prosecutor"],
      mesereau: ["defence", "defense"],
      dimond: ["diane"],
      diane: ["dimond"],
      estate: ["probate"],
      probate: ["estate"],
      conspiracy: ["denial", "theory"],
      denial: ["conspiracy"],
      intimidation: ["harassment"],
      harassment: ["intimidation"]
    }

  };

  // ===========================================================================
  // Lightweight English stemmer (Porter-inspired, conservative)
  // ===========================================================================
  function stem(word) {
    if (!word || word.length < 3) return word;
    var w = word;

    // Never stem high-value brands / products – keep the surface form stable
    // so "youtube", "photoshop", "chrome" etc. match exactly after normalisation.
    if (CONFIG.highValueTerms[w]) return w;

    // Common irregular / short forms we want to keep stable
    var irregular = {
      mice: 'mouse', geese: 'goose', children: 'child',
      feet: 'foot', teeth: 'tooth', men: 'man', women: 'woman',
      criteria: 'criterion', data: 'datum', media: 'medium',
      // Keep key domain name surface forms stable after light stemming
      chandlers: 'chandler', robsons: 'robson', safechucks: 'safechuck',
      arvizos: 'arvizo', allegations: 'allegation', settlements: 'settlement',
      lawsuits: 'lawsuit', testimonies: 'testimony', transcripts: 'transcript',
      sleepovers: 'sleepover', conspiracies: 'conspiracy'
    };
    if (irregular[w]) return irregular[w];

    // Possessives
    if (w.endsWith("'s")) w = w.slice(0, -2);
    else if (w.endsWith("'")) w = w.slice(0, -1);

    // Plurals / verb forms – conservative rules only
    if (w.length > 4 && /[^aeiou]ies$/.test(w)) {
      w = w.slice(0, -3) + 'y';
    } else if (w.length > 4 && /(ches|shes|sses|xes|zes|oes)$/.test(w)) {
      w = w.slice(0, -2);
    } else if (w.length > 3 && /[a-z]s$/.test(w) && !/(ss|us|is|os|as)$/.test(w)) {
      w = w.slice(0, -1);
    }

    // -ing / -ed (very light)
    if (w.length > 5 && /ing$/.test(w) && /[aeiou]/.test(w.slice(0, -3))) {
      var base = w.slice(0, -3);
      if (base.length >= 3) w = base;
    } else if (w.length > 4 && /ed$/.test(w) && /[aeiou]/.test(w.slice(0, -2))) {
      var base2 = w.slice(0, -2);
      if (base2.length >= 3) w = base2;
    }

    // -ly, -ment, -ness, -tion / -sion (light)
    if (w.length > 5 && /ly$/.test(w)) w = w.slice(0, -2);
    if (w.length > 6 && /ment$/.test(w)) w = w.slice(0, -4);
    if (w.length > 6 && /ness$/.test(w)) w = w.slice(0, -4);
    if (w.length > 6 && /(tion|sion)$/.test(w)) w = w.slice(0, -3);

    // Re-check after light stemming (e.g. "youtubes" → "youtube")
    if (CONFIG.highValueTerms[w]) return w;

    return w;
  }

  // ===========================================================================
  // Text normalisation & tokenisation
  // ===========================================================================
  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalize(text) {
    if (!text) return '';
    var s = String(text);

    // CamelCase / acronym boundaries
    s = s
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');

    s = s.toLowerCase();
    s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    // Smart / curly quotes & apostrophes → ASCII so "Chandler's" / "Chandler’s" both work
    s = s
      .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"');

    for (var ch in CONFIG.characterReplacements) {
      if (Object.prototype.hasOwnProperty.call(CONFIG.characterReplacements, ch)) {
        s = s.replace(new RegExp(ch, 'g'), CONFIG.characterReplacements[ch]);
      }
    }

    // All dash / hyphen variants → join (wi-fi = wifi = wi‑fi)
    // Covers ASCII hyphen-minus, non-breaking hyphen, en/em dashes, minus, etc.
    s = s.replace(/[\u002D\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g, '');
    // Remaining non-word → space
    s = s.replace(/[^\w\s']/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function tokenize(text, doStem) {
    if (!text) return [];
    var original = String(text);

    // Collect joined forms of original hyphenated words before hyphens are stripped
    // Include common Unicode dash characters, not only ASCII "-"
    var hyphenJoined = [];
    original.replace(/[A-Za-z0-9]+(?:[\u002D\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D][A-Za-z0-9]+)+/g, function (match) {
      var joined = normalize(match); // already strips all dash variants
      if (joined) hyphenJoined.push(joined);
      return match;
    });

    var norm = normalize(original);
    if (!norm && !hyphenJoined.length) return [];

    var tokens = norm ? norm.split(/\s+/).filter(Boolean) : [];

    // Also index joined consecutive pairs (handles "wi fi" in text matching "wifi" query)
    var pairJoined = [];
    for (var i = 0; i < tokens.length - 1; i++) {
      var a = tokens[i];
      var b = tokens[i + 1];
      // Only join short-ish parts to avoid noisy long concatenations
      if (a.length <= 8 && b.length <= 8 && a.length + b.length <= 14) {
        pairJoined.push(a + b);
      }
    }

    var all = tokens.concat(hyphenJoined, pairJoined);
    if (doStem) {
      all = all.map(stem);
    }
    return unique(all.filter(Boolean));
  }

  function isStop(term) {
    return !!CONFIG.stopWords[term];
  }

  function unique(arr) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      if (v && !seen[v]) {
        seen[v] = true;
        out.push(v);
      }
    }
    return out;
  }

  // ===========================================================================
  // Query analysis
  // ===========================================================================
  function parseQuery(query) {
    var phrases = [];
    var rawTerms = [];
    var re = /"([^"]+)"|(\S+)/g;
    var m;
    while ((m = re.exec(query)) !== null) {
      if (m[1]) {
        // Quoted phrase: normalise (hyphens stripped) so "wi-fi speed" = "wifi speed"
        phrases.push(normalize(m[1]));
      } else if (m[2]) {
        // Each token is normalised independently → "wi-fi" becomes single term "wifi"
        var t = normalize(m[2]);
        if (t) {
          // If normalisation produced multiple words (rare), keep them separate
          t.split(/\s+/).forEach(function (part) {
            if (part) rawTerms.push(part);
          });
        }
      }
    }

    // Stemmed forms for indexing / BM25
    var stemmed = unique(rawTerms.map(stem).filter(Boolean));

    // Meaningful terms = non-stop stemmed terms only.
    // Pure stop-word queries (e.g. "was", "the") must not return results
    // unless accompanied by at least one content-bearing term (or a phrase).
    var meaningful = stemmed.filter(function (t) { return !isStop(t); });

    // Content-bearing terms drive coverage requirements
    var contentTerms = meaningful.filter(function (t) {
      return !CONFIG.weakQueryTerms[t];
    });
    if (!contentTerms.length) contentTerms = meaningful.slice();

    // Query expansion via synonyms (conservative, stem-level)
    var expanded = meaningful.slice();
    meaningful.forEach(function (t) {
      var syns = CONFIG.synonyms[t];
      if (syns) {
        syns.forEach(function (s) {
          // Synonym strings may contain hyphens – normalise first
          var st = stem(normalize(s));
          if (st && expanded.indexOf(st) === -1) expanded.push(st);
        });
      }
    });

    // Hyphen / space equivalence for the query side:
    // "wi fi" must also look up "wifi"; "self care" → "selfcare"
    // Join adjacent raw terms (and their stems) as extra search terms.
    for (var i = 0; i < rawTerms.length - 1; i++) {
      var joined = rawTerms[i] + rawTerms[i + 1];
      var joinedStem = stem(joined);
      if (joined && expanded.indexOf(joined) === -1) expanded.push(joined);
      if (joinedStem && expanded.indexOf(joinedStem) === -1) expanded.push(joinedStem);
    }
    // Also join triples for compounds like "full fibre broadband" → less critical
    for (var j = 0; j < rawTerms.length - 2; j++) {
      var joined3 = rawTerms[j] + rawTerms[j + 1] + rawTerms[j + 2];
      var joined3Stem = stem(joined3);
      if (joined3.length <= 18) {
        if (expanded.indexOf(joined3) === -1) expanded.push(joined3);
        if (joined3Stem && expanded.indexOf(joined3Stem) === -1) expanded.push(joined3Stem);
      }
    }

    return {
      original: (query || '').trim(),
      rawTerms: unique(rawTerms),
      stemmed: stemmed,
      meaningful: meaningful,
      contentTerms: contentTerms,
      expanded: unique(expanded),
      phrases: phrases,
      isPhraseQuery: phrases.length > 0 || rawTerms.length >= 2
    };
  }

  // ===========================================================================
  // Inverted index
  // ===========================================================================
  /**
   * Index structure:
   * {
   *   docs: [ { id, href, title, description, titleTokens, descTokens, hrefTokens,
   *             titleLen, descLen, hrefLen } ],
   *   inv:  { term → { docId → { title: tf, desc: tf, href: tf } } },
   *   df:   { term → number of docs containing term },
   *   N:    total docs,
   *   avgTitleLen, avgDescLen, avgHrefLen
   * }
   */
  var INDEX = null;
  var registeredDocuments = [];
  var searchCache = new Map();

  function getSourceDocuments() {
    var sources = [];
    if (Array.isArray(window.SearchX20Documents)) {
      sources = sources.concat(window.SearchX20Documents);
    }
    if (Array.isArray(window.SearchX10Documents)) {
      sources = sources.concat(window.SearchX10Documents);
    }
    if (Array.isArray(window.SearchX30Documents)) {
      sources = sources.concat(window.SearchX30Documents);
    }
    if (Array.isArray(window.documents) &&
        window.documents !== window.SearchX20Documents &&
        window.documents !== window.SearchX10Documents &&
        window.documents !== window.SearchX30Documents) {
      sources = sources.concat(window.documents);
    }
    if (registeredDocuments.length) {
      sources = sources.concat(registeredDocuments);
    }

    var seen = Object.create(null);
    return sources.filter(function (doc) {
      if (!doc || typeof doc !== 'object') return false;
      var href = String(doc.href || doc.url || doc.link || '').trim();
      if (!href || seen[href]) return false;
      seen[href] = true;
      return true;
    });
  }

  function buildIndex() {
    var raw = getSourceDocuments();
    var docs = [];
    var inv = Object.create(null);
    var df = Object.create(null);
    var totalTitle = 0;
    var totalDesc = 0;
    var totalHref = 0;

    for (var i = 0; i < raw.length; i++) {
      var d = raw[i];
      var title = String(d.title || '');
      var description = String(d.description || '');
      var href = String(d.href || d.url || d.link || '');

      var titleTokens = tokenize(title, true);
      var descTokens = tokenize(description, true);
      var hrefTokens = tokenize(href.replace(/[\/\-_\.]+/g, ' '), true);

      var doc = {
        id: i,
        href: href,
        title: title,
        description: description,
        titleTokens: titleTokens,
        descTokens: descTokens,
        hrefTokens: hrefTokens,
        titleLen: Math.max(titleTokens.length, 1),
        descLen: Math.max(descTokens.length, 1),
        hrefLen: Math.max(hrefTokens.length, 1)
      };
      docs.push(doc);

      totalTitle += doc.titleLen;
      totalDesc += doc.descLen;
      totalHref += doc.hrefLen;

      // Posting lists – field-specific term frequencies
      // Single-letter terms are normally skipped, except "x" (X / formerly Twitter).
      function addField(tokens, field) {
        var seenInDoc = Object.create(null);
        for (var t = 0; t < tokens.length; t++) {
          var term = tokens[t];
          if (!term || (term.length < 2 && term !== 'x')) continue;
          if (!inv[term]) inv[term] = Object.create(null);
          if (!inv[term][i]) inv[term][i] = { title: 0, desc: 0, href: 0 };
          inv[term][i][field]++;
          if (!seenInDoc[term]) {
            seenInDoc[term] = true;
            df[term] = (df[term] || 0) + 1;
          }
        }
      }
      addField(titleTokens, 'title');
      addField(descTokens, 'desc');
      addField(hrefTokens, 'href');
    }

    var N = docs.length || 1;
    INDEX = {
      docs: docs,
      inv: inv,
      df: df,
      N: N,
      avgTitleLen: totalTitle / N,
      avgDescLen: totalDesc / N,
      avgHrefLen: totalHref / N,
      builtAt: Date.now()
    };

    searchCache.clear();
    return INDEX;
  }

  function ensureIndex() {
    if (!INDEX) buildIndex();
    return INDEX;
  }

  // ===========================================================================
  // BM25 scoring
  // ===========================================================================
  function idf(term, index) {
    var n = index.df[term] || 0;
    // Robertson-Sparck Jones IDF with +0.5 smoothing
    return Math.log(1 + (index.N - n + 0.5) / (n + 0.5));
  }

  function bm25Field(tf, docLen, avgLen, k1, b) {
    if (tf <= 0) return 0;
    var norm = 1 - b + b * (docLen / (avgLen || 1));
    return (tf * (k1 + 1)) / (tf + k1 * norm);
  }

  function scoreDocument(doc, q, index) {
    var score = 0;
    var matchedTerms = 0;
    var strongMatches = 0;
    var hasTitleHit = false;
    var hasPhraseHit = false;
    var hasBrandHit = false;
    var k1 = CONFIG.k1;
    var b = CONFIG.b;
    var fw = CONFIG.fieldWeights;
    var brandBoost = CONFIG.brandBoost || 1;
    var descBrandBoost = CONFIG.descriptionBrandBoost || 1;

    // ---- Exact / expanded term scoring via inverted index ----
    var termSet = q.expanded;
    for (var ti = 0; ti < termSet.length; ti++) {
      var term = termSet[ti];
      var postings = index.inv[term];
      if (!postings || !postings[doc.id]) continue;

      var p = postings[doc.id];
      var termIdf = idf(term, index);
      var termScore = 0;
      var isHighValue = !!CONFIG.highValueTerms[term];

      if (p.title) {
        var titlePart = termIdf * bm25Field(p.title, doc.titleLen, index.avgTitleLen, k1, b) * fw.title;
        if (isHighValue) titlePart *= brandBoost;
        termScore += titlePart;
        hasTitleHit = true;
        strongMatches++;
        if (isHighValue) hasBrandHit = true;
      }
      if (p.href) {
        var hrefPart = termIdf * bm25Field(p.href, doc.hrefLen, index.avgHrefLen, k1, b) * fw.href;
        if (isHighValue) hrefPart *= brandBoost;
        termScore += hrefPart;
        if (isHighValue) hasBrandHit = true;
      }
      if (p.desc) {
        // Description matches of brands / products get the strongest relative boost
        // so that a body-text mention of "YouTube" or "Photoshop" ranks well above
        // generic description vocabulary.
        var descPart = termIdf * bm25Field(p.desc, doc.descLen, index.avgDescLen, k1, b) * fw.description;
        if (isHighValue) {
          descPart *= brandBoost * descBrandBoost;
          hasBrandHit = true;
        }
        termScore += descPart;
      }

      if (termScore > 0) {
        score += termScore;
        matchedTerms++;
      }
    }

    // ---- Fuzzy fallback for meaningful terms with zero exact hits ----
    if (CONFIG.fuzzyEnabled) {
      for (var fi = 0; fi < q.meaningful.length; fi++) {
        var mterm = q.meaningful[fi];
        if (mterm.length < 5) continue;
        if (index.inv[mterm] && index.inv[mterm][doc.id]) continue; // already exact

        var maxEdits = CONFIG.fuzzyMaxEdits(mterm.length);
        if (maxEdits === 0) continue;

        var isHighValueFuzzy = !!CONFIG.highValueTerms[mterm];
        var fuzzyMultiplier = isHighValueFuzzy ? brandBoost * 0.9 : 1;

        var fuzzyHit = false;
        // Search title tokens first (higher value)
        for (var ft = 0; ft < doc.titleTokens.length && !fuzzyHit; ft++) {
          if (editDistance(mterm, doc.titleTokens[ft], maxEdits) <= maxEdits) {
            score += idf(mterm, index) * 0.8 * fw.title * CONFIG.fuzzyWeight * fuzzyMultiplier;
            hasTitleHit = true;
            matchedTerms += 0.5;
            fuzzyHit = true;
            if (isHighValueFuzzy) hasBrandHit = true;
          }
        }
        if (!fuzzyHit) {
          for (var fd = 0; fd < doc.descTokens.length; fd++) {
            if (editDistance(mterm, doc.descTokens[fd], maxEdits) <= maxEdits) {
              var descFuzzy = idf(mterm, index) * 0.5 * fw.description * CONFIG.fuzzyWeight * fuzzyMultiplier;
              if (isHighValueFuzzy) descFuzzy *= descBrandBoost;
              score += descFuzzy;
              matchedTerms += 0.35;
              if (isHighValueFuzzy) hasBrandHit = true;
              break;
            }
          }
        }
      }
    }

    // ---- Phrase matching (original surface forms) ----
    var titleNorm = normalize(doc.title);
    var descNorm = normalize(doc.description);
    var hrefNorm = normalize(doc.href);

    // Quoted phrases
    for (var pi = 0; pi < q.phrases.length; pi++) {
      var ph = q.phrases[pi];
      if (!ph) continue;
      if (titleNorm.indexOf(ph) !== -1) {
        score += CONFIG.phraseBonus * 1.6;
        hasPhraseHit = true;
        hasTitleHit = true;
      } else if (descNorm.indexOf(ph) !== -1) {
        score += CONFIG.phraseBonus;
        hasPhraseHit = true;
      } else if (hrefNorm.indexOf(ph) !== -1) {
        score += CONFIG.phraseBonus * 0.7;
        hasPhraseHit = true;
      }
    }

    // Multi-word query as contiguous phrase (unquoted)
    if (q.rawTerms.length >= 2) {
      var fullPhrase = q.rawTerms.join(' ');
      var compact = q.rawTerms.join('');
      if (titleNorm.indexOf(fullPhrase) !== -1 || titleNorm.indexOf(compact) !== -1) {
        score += CONFIG.fullPhraseBonus;
        hasPhraseHit = true;
        hasTitleHit = true;
      } else if (descNorm.indexOf(fullPhrase) !== -1 || descNorm.indexOf(compact) !== -1) {
        score += CONFIG.fullPhraseBonus * 0.85;
        hasPhraseHit = true;
      } else {
        // Sliding windows of 2..n-1 terms
        for (var run = q.rawTerms.length - 1; run >= 2; run--) {
          var found = false;
          for (var start = 0; start <= q.rawTerms.length - run; start++) {
            var runPhrase = q.rawTerms.slice(start, start + run).join(' ');
            if (titleNorm.indexOf(runPhrase) !== -1) {
              score += CONFIG.phraseBonus * (0.6 + 0.4 * (run / q.rawTerms.length));
              hasPhraseHit = true;
              hasTitleHit = true;
              found = true;
              break;
            }
            if (descNorm.indexOf(runPhrase) !== -1) {
              score += CONFIG.phraseBonus * 0.7 * (run / q.rawTerms.length);
              hasPhraseHit = true;
              found = true;
              break;
            }
          }
          if (found) break;
        }
      }
    }

    // ---- Proximity bonus (ordered pairs within a window) ----
    if (q.meaningful.length >= 2) {
      var tokens = doc.titleTokens.concat(doc.descTokens);
      for (var a = 0; a < q.meaningful.length - 1; a++) {
        var t1 = q.meaningful[a];
        var t2 = q.meaningful[a + 1];
        var pos1 = -1;
        for (var p = 0; p < tokens.length; p++) {
          if (tokens[p] === t1) { pos1 = p; break; }
        }
        if (pos1 < 0) continue;
        for (var p2 = pos1 + 1; p2 < Math.min(tokens.length, pos1 + CONFIG.proximityWindow + 1); p2++) {
          if (tokens[p2] === t2) {
            score += CONFIG.proximityBonus * (1 - (p2 - pos1) / (CONFIG.proximityWindow + 1));
            break;
          }
        }
      }
    }

    // ---- Coverage & quality gates ----
    // Coverage is measured against content-bearing terms so that words like
    // "best", "guide", "free" do not hide otherwise excellent matches.
    var coverageBase = (q.contentTerms && q.contentTerms.length)
      ? q.contentTerms.length
      : q.meaningful.length;
    var coverage = coverageBase
      ? matchedTerms / coverageBase
      : (hasPhraseHit ? 1 : 0);

    if (coverageBase >= 2 && coverage < CONFIG.minCoverage && !hasPhraseHit) {
      return 0;
    }

    if (score < CONFIG.minScore && !hasPhraseHit) {
      return 0;
    }

    // Prefer documents that hit the title or contain a strong phrase
    if (hasTitleHit) score *= 1.22;
    if (hasPhraseHit) score *= 1.15;

    // Extra lift when a known brand / product / service matched
    // (especially useful when the match lives in the description)
    if (hasBrandHit) score *= 1.18;

    // Slight preference for concise, informative titles
    if (doc.title.length > 0 && doc.title.length < 70) score += 1.2;

    // Coverage multiplier
    if (coverage > 0) {
      score *= (1 + (coverage - 0.3) * 1.4);
    }

    // Full coverage bonus
    if (q.meaningful.length >= 2 && matchedTerms >= q.meaningful.length) {
      score += 8;
    }

    return score;
  }

  /**
   * Damerau-Levenshtein distance (insert, delete, substitute, adjacent transpose)
   * with early exit when distance can only exceed maxDist.
   * Transpositions catch common typos like "winodws" ↔ "windows".
   */
  function editDistance(a, b, maxDist) {
    if (a === b) return 0;
    if (!a || !b) return maxDist + 1;
    if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;

    var al = a.length;
    var bl = b.length;
    var matrix = [];
    var i, j;

    for (i = 0; i <= bl; i++) matrix[i] = [i];
    for (j = 0; j <= al; j++) matrix[0][j] = j;

    for (i = 1; i <= bl; i++) {
      var rowMin = maxDist + 1;
      for (j = 1; j <= al; j++) {
        var cost = b.charAt(i - 1) === a.charAt(j - 1) ? 0 : 1;
        var del = matrix[i - 1][j] + 1;
        var ins = matrix[i][j - 1] + 1;
        var sub = matrix[i - 1][j - 1] + cost;
        var best = Math.min(del, ins, sub);

        // Adjacent transposition
        if (i > 1 && j > 1 &&
            b.charAt(i - 1) === a.charAt(j - 2) &&
            b.charAt(i - 2) === a.charAt(j - 1)) {
          best = Math.min(best, matrix[i - 2][j - 2] + 1);
        }

        matrix[i][j] = best;
        if (best < rowMin) rowMin = best;
      }
      if (rowMin > maxDist) return maxDist + 1;
    }
    return matrix[bl][al];
  }

  // ===========================================================================
  // Highlighting & snippets (descriptions only)
  // ===========================================================================
  function getHighlightNeedles(q) {
    var needles = [];
    if (q.phrases && q.phrases.length) {
      q.phrases.forEach(function (p) { if (p) needles.push(p); });
    }
    if (q.rawTerms.length >= 2) {
      needles.push(q.rawTerms.join(' '));
      for (var len = q.rawTerms.length; len >= 2; len--) {
        for (var i = 0; i <= q.rawTerms.length - len; i++) {
          needles.push(q.rawTerms.slice(i, i + len).join(' '));
        }
      }
    }
    q.rawTerms.forEach(function (t) {
      if (t && t.length >= 4) needles.push(t);
    });

    var seen = Object.create(null);
    var uniqueNeedles = [];
    needles.forEach(function (n) {
      var key = n.toLowerCase();
      if (n && !seen[key]) {
        seen[key] = true;
        uniqueNeedles.push(n);
      }
    });
    uniqueNeedles.sort(function (a, b) { return b.length - a.length; });
    return uniqueNeedles;
  }

  function highlightText(text, q) {
    if (!text) return '';
    var needles = getHighlightNeedles(q);
    if (!needles.length) return escapeHtml(text);

    var patterns = needles.map(function (n) {
      return n.split('').map(function (ch) {
        return escapeRegExp(ch);
      }).join('[-\\s]?');
    });
    var re = new RegExp('(' + patterns.join('|') + ')', 'gi');
    var parts = String(text).split(re);
    var result = '';
    for (var i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        result += '<span class="x30-highlight x20-highlight">' + escapeHtml(parts[i]) + '</span>';
      } else {
        result += escapeHtml(parts[i]);
      }
    }
    return result;
  }

  function truncateAroundMatch(str, max, q) {
    if (!str || str.length <= max) return str || '';

    var needles = getHighlightNeedles(q);
    var lower = str.toLowerCase();
    var bestStart = -1;
    var bestLen = 0;

    for (var n = 0; n < needles.length; n++) {
      var needle = needles[n];
      if (!needle || needle.length < 2) continue;
      var idx = lower.indexOf(needle.toLowerCase());
      if (idx !== -1) {
        bestStart = idx;
        bestLen = needle.length;
        break; // longest-first
      }
      try {
        var flex = needle.split('').map(function (ch) {
          return escapeRegExp(ch);
        }).join('[-\\s]?');
        var m = new RegExp(flex, 'i').exec(str);
        if (m && m[0].length > bestLen) {
          bestStart = m.index;
          bestLen = m[0].length;
          break;
        }
      } catch (e) { /* ignore */ }
    }

    var start = 0;
    var end = max;
    if (bestStart >= 0) {
      start = Math.max(0, bestStart - Math.floor(max * 0.28));
      end = start + max;
      if (bestStart + bestLen > end) {
        end = Math.min(str.length, bestStart + bestLen + Math.floor(max * 0.12));
        start = Math.max(0, end - max);
      }
      if (end > str.length) {
        end = str.length;
        start = Math.max(0, end - max);
      }
    }

    var cut = str.slice(start, end);
    if (end < str.length) {
      var lastSpace = cut.lastIndexOf(' ');
      if (lastSpace > cut.length * 0.55) cut = cut.slice(0, lastSpace);
      cut += '…';
    }
    if (start > 0) {
      var firstSpace = cut.indexOf(' ');
      if (firstSpace > 0 && firstSpace < 18) cut = cut.slice(firstSpace + 1);
      cut = '…' + cut;
    }
    return cut;
  }

  // ===========================================================================
  // Core search
  // ===========================================================================
  function search(query) {
    var index = ensureIndex();
    if (!index.docs.length) {
      return { results: [], total: 0, message: 'No documents loaded.' };
    }

    var trimmed = (query || '').trim();
    if (trimmed.length < CONFIG.minQueryLength) {
      return { results: [], total: 0, message: 'Please enter a search term.' };
    }

    var cacheKey = normalize(trimmed);
    if (searchCache.has(cacheKey)) {
      var cached = searchCache.get(cacheKey);
      searchCache.delete(cacheKey);
      searchCache.set(cacheKey, cached);
      return cached;
    }

    var q = parseQuery(trimmed);
    // Require at least one non-stop term or a quoted phrase.
    // Lone stop words such as "was", "the", "and" produce no results.
    if ((!q.meaningful || !q.meaningful.length) && !q.phrases.length) {
      return { results: [], total: 0, message: 'Please enter a search term.' };
    }

    // Candidate generation from inverted index (union of postings)
    var candidateIds = Object.create(null);
    var termsForLookup = q.expanded;
    for (var i = 0; i < termsForLookup.length; i++) {
      var postings = index.inv[termsForLookup[i]];
      if (!postings) continue;
      for (var docId in postings) {
        if (Object.prototype.hasOwnProperty.call(postings, docId)) {
          candidateIds[docId] = true;
        }
      }
    }

    // Also consider fuzzy candidates if few exact hits
    var candidateList = Object.keys(candidateIds).map(Number);
    if (candidateList.length < 8 && CONFIG.fuzzyEnabled) {
      for (var di = 0; di < index.docs.length; di++) {
        if (candidateIds[di]) continue;
        // cheap pre-filter: any title token within edit distance of a meaningful term
        var doc = index.docs[di];
        var added = false;
        for (var mt = 0; mt < q.meaningful.length && !added; mt++) {
          var term = q.meaningful[mt];
          if (term.length < 5) continue;
          var maxE = CONFIG.fuzzyMaxEdits(term.length);
          for (var tt = 0; tt < doc.titleTokens.length; tt++) {
            if (editDistance(term, doc.titleTokens[tt], maxE) <= maxE) {
              candidateIds[di] = true;
              added = true;
              break;
            }
          }
        }
      }
      candidateList = Object.keys(candidateIds).map(Number);
    }

    // If still empty, fall back to full scan (rare – short or stop-word-only queries)
    if (!candidateList.length) {
      candidateList = index.docs.map(function (d) { return d.id; });
    }

    var scored = [];
    for (var c = 0; c < candidateList.length; c++) {
      var doc = index.docs[candidateList[c]];
      var s = scoreDocument(doc, q, index);
      if (s > 0) {
        scored.push({ doc: doc, score: s });
      }
    }

    scored.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return (a.doc.title || '').localeCompare(b.doc.title || '');
    });

    var limited = scored.slice(0, CONFIG.maxResults);
    var results = limited.map(function (item) {
      return {
        href: item.doc.href,
        title: item.doc.title,
        description: item.doc.description,
        score: Math.round(item.score * 100) / 100,
        titleHtml: escapeHtml(item.doc.title),
        descriptionHtml: highlightText(
          truncateAroundMatch(item.doc.description, CONFIG.maxSnippetLength, q),
          q
        )
      };
    });

    var message;
    if (results.length === 0) {
      message = 'No results found for “' + escapeHtml(trimmed) + '”.';
    } else if (results.length === 1) {
      message = 'Displaying 1 result.';
    } else {
      message = 'Displaying ' + results.length + ' results' +
        (scored.length > CONFIG.maxResults
          ? ' (top ' + CONFIG.maxResults + ' of ' + scored.length + ')'
          : '') + '.';
    }

    var payload = {
      results: results,
      total: scored.length,
      message: message,
      query: q
    };

    searchCache.set(cacheKey, payload);
    while (searchCache.size > CONFIG.cacheSize) {
      var oldest = searchCache.keys().next().value;
      searchCache.delete(oldest);
    }

    return payload;
  }

  // ===========================================================================
  // DOM integration (Bootstrap Studio compatible)
  // ===========================================================================
  function getEls() {
    return {
      form: document.getElementById('x30-search-form') || document.getElementById('x20-search-form'),
      input: document.getElementById('x30-search-input') || document.getElementById('x20-search-input'),
      results: document.getElementById('x30-results') || document.getElementById('x20-results'),
      status: document.getElementById('x30-status') || document.getElementById('x20-status'),
      clearBtn: document.getElementById('x30-clear-button') || document.getElementById('x20-clear-button'),
      panel: document.getElementById('search-x30') || document.getElementById('search-x20'),
      modal: document.getElementById('search-x30-modal') || document.getElementById('search-x20-modal')
    };
  }

  function renderResults(payload) {
    var els = getEls();
    if (!els.results || !els.status) return;

    els.status.textContent = payload.message || '';
    els.results.innerHTML = '';

    if (!payload.results || !payload.results.length) return;

    var frag = document.createDocumentFragment();
    payload.results.forEach(function (r) {
      var article = document.createElement('article');
      article.className = 'x30-result x20-result';
      article.setAttribute('role', 'listitem');

      var link = document.createElement('a');
      link.className = 'x30-result-title x20-result-title';
      link.href = r.href;
      link.innerHTML = r.titleHtml;

      var desc = document.createElement('div');
      desc.className = 'x30-result-description x20-result-description';
      desc.innerHTML = r.descriptionHtml;

      article.appendChild(link);
      article.appendChild(desc);
      frag.appendChild(article);
    });
    els.results.appendChild(frag);
  }

  function clearSearch() {
    var els = getEls();
    if (els.input) {
      els.input.value = '';
      els.input.focus();
    }
    renderResults({ results: [], total: 0, message: '' });
  }

  function performSearch() {
    var els = getEls();
    if (!els.input) return;
    var payload = search(els.input.value);
    renderResults(payload);
  }

  function registerDocument(titleOrObj, description, href) {
    var doc;
    if (titleOrObj && typeof titleOrObj === 'object') {
      doc = Object.assign({}, titleOrObj);
    } else {
      doc = { title: titleOrObj, description: description, href: href };
    }
    registeredDocuments.push(doc);
    INDEX = null; // force rebuild
  }

  var initAttempts = 0;

  function init() {
    var els = getEls();
    if (!els.form || !els.input) {
      // In non-browser environments (tests) there is no DOM – skip binding.
      if (typeof document === 'undefined' || !document.getElementById) {
        try { ensureIndex(); } catch (e) { /* ignore */ }
        return;
      }
      if (initAttempts++ < 40) {
        setTimeout(init, 120);
      }
      return;
    }
    if (els.form.dataset.x30Bound === '1') return;
    els.form.dataset.x30Bound = '1';

    els.form.addEventListener('submit', function (e) {
      e.preventDefault();
      performSearch();
    });

    if (els.clearBtn) {
      els.clearBtn.addEventListener('click', function () {
        clearSearch();
      });
    }

    if (els.panel) {
      els.panel.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') clearSearch();
      });
    }

    if (els.modal) {
      els.modal.addEventListener('shown.bs.modal', function () {
        if (els.input) els.input.focus();
      });
    }

    // Pre-build index so first search is fast
    try { ensureIndex(); } catch (e) { /* documents may load later */ }

    renderResults({ results: [], total: 0, message: '' });
  }

  // ===========================================================================
  // Public API
  // ===========================================================================
  window.SearchX30 = {
    version: CONFIG.version,
    search: search,
    performSearch: performSearch,
    clear: clearSearch,
    addDocument: registerDocument,
    registerDocument: registerDocument,
    rebuild: function () {
      INDEX = null;
      searchCache.clear();
      ensureIndex();
      var els = getEls();
      if (els.input && els.input.value.trim()) performSearch();
    },
    getDocumentCount: function () {
      return ensureIndex().docs.length;
    },
    getMaxResults: function () { return CONFIG.maxResults; },
    setMaxResults: function (value) {
      var n = Number(value);
      if (!Number.isFinite(n) || n < 1) return false;
      CONFIG.maxResults = Math.floor(n);
      var els = getEls();
      if (els.input && els.input.value.trim()) performSearch();
      return true;
    },
    getStatus: function () {
      var idx = ensureIndex();
      return {
        version: CONFIG.version,
        documents: idx.docs.length,
        terms: Object.keys(idx.inv).length,
        maxResults: CONFIG.maxResults,
        cacheSize: searchCache.size,
        fuzzyEnabled: CONFIG.fuzzyEnabled
      };
    },
    clearCache: function () { searchCache.clear(); },
    config: CONFIG
  };

  // Compatibility aliases so existing X20 markup keeps working
  window.SearchX20 = window.SearchX30;
  window.SearchX20AddDocument = registerDocument;
  if (typeof window.addDocument !== 'function') {
    window.addDocument = registerDocument;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  document.addEventListener('SearchX20DocumentsReady', function () {
    INDEX = null;
    init();
  });
  document.addEventListener('SearchX30DocumentsReady', function () {
    INDEX = null;
    init();
  });
  document.addEventListener('SearchX10DocumentsReady', function () {
    INDEX = null;
    init();
  });
})();
