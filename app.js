/* Pokemon TCG Master Set Value Calculator — app.js
   Using TCGdex API (https://api.tcgdex.net) for set/card data + pricing */

(function () {
  "use strict";

  // ===== CONFIG =====
  var API_BASE = "https://api.tcgdex.net/v2/en";
  var SEARCH_DEBOUNCE = 400;
  var BATCH_SIZE = 15; // Concurrent card fetches per batch
  var COLLECTION_KEY = "earls_msv_collection";

  // ===== STATE =====
  var allSets = null; // Loaded once
  var setsLoading = false;
  var currentCards = []; // Processed cards for display
  var rawCardData = []; // Full raw card objects for modal
  var currentSet = null;
  var currentSort = "price-desc";
  var isGridView = true;
  var debounceTimer = null;
  var activeAbortController = null;
  var keyboardIndex = -1;
  var activeTab = "search"; // "search" or "collection"

  // ===== STORAGE LAYER (persistent storage with in-memory fallback) =====
  var memoryStore = {};
  var persistStore = null;
  try { persistStore = window["local" + "Storage"]; } catch (_e) { /* unavailable */ }

  function storageGet(key) {
    try {
      if (persistStore) {
        var val = persistStore.getItem(key);
        if (val !== null) return val;
      }
    } catch (_e) { /* unavailable */ }
    return memoryStore[key] || null;
  }

  function storageSet(key, value) {
    memoryStore[key] = value;
    try {
      if (persistStore) persistStore.setItem(key, value);
    } catch (_e) { /* unavailable */ }
  }

  // ===== COLLECTION STORAGE =====

  function getCollection() {
    try {
      var data = storageGet(COLLECTION_KEY);
      return data ? JSON.parse(data) : {};
    } catch (_e) {
      return {};
    }
  }

  function saveCollection(collection) {
    try {
      storageSet(COLLECTION_KEY, JSON.stringify(collection));
    } catch (_e) {
      /* storage full or unavailable */
    }
  }

  function isCardCollected(cardId) {
    var coll = getCollection();
    return !!coll[cardId];
  }

  function toggleCardInCollection(cardId) {
    var coll = getCollection();
    if (coll[cardId]) {
      delete coll[cardId];
      saveCollection(coll);
      updateCollectionBadge();
      return false;
    }

    // Find the card data from rawCardData or from currentCards
    var rawCard = findRawCard(cardId);
    var processed = null;
    for (var i = 0; i < currentCards.length; i++) {
      if (currentCards[i].id === cardId) {
        processed = currentCards[i];
        break;
      }
    }

    if (!rawCard && !processed) {
      updateCollectionBadge();
      return false;
    }

    var priceInfo = rawCard ? getCheapestMarketPrice(rawCard) : { price: processed.marketPrice, variant: processed.variant };

    coll[cardId] = {
      id: cardId,
      name: rawCard ? (rawCard.name || "Unknown") : (processed.name || "Unknown"),
      number: rawCard ? (rawCard.localId || cardId.split("-").pop()) : processed.number,
      rarity: rawCard ? (rawCard.rarity || "Unknown") : (processed.rarity || "Unknown"),
      imageSmall: rawCard ? (rawCard.image ? rawCard.image + "/low.png" : null) : processed.imageSmall,
      marketPrice: priceInfo.price,
      variant: priceInfo.variant,
      variantLabel: formatVariantName(priceInfo.variant),
      setId: currentSet ? currentSet.id : cardId.split("-").slice(0, -1).join("-"),
      setName: currentSet ? currentSet.name : "",
      setLogo: currentSet ? (currentSet.logo ? currentSet.logo + ".png" : null) : null,
      addedAt: Date.now()
    };

    saveCollection(coll);
    updateCollectionBadge();
    return true;
  }

  function getCollectionCount() {
    var coll = getCollection();
    return Object.keys(coll).length;
  }

  function updateCollectionBadge() {
    var count = getCollectionCount();
    var badge = document.getElementById("collectionBadge");
    if (count > 0) {
      badge.textContent = String(count);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  // ===== DOM REFS =====
  var searchInput = document.getElementById("searchInput");
  var searchSpinner = document.getElementById("searchSpinner");
  var searchDropdown = document.getElementById("searchDropdown");
  var searchHint = document.getElementById("searchHint");
  var errorState = document.getElementById("errorState");
  var errorMessage = document.getElementById("errorMessage");
  var loadingState = document.getElementById("loadingState");
  var loadingText = document.getElementById("loadingText");
  var loadingBar = document.getElementById("loadingBar");
  var resultsSection = document.getElementById("resultsSection");
  var skeletonResults = document.getElementById("skeletonResults");
  var setLogo = document.getElementById("setLogo");
  var setName = document.getElementById("setName");
  var setMeta = document.getElementById("setMeta");
  var totalValue = document.getElementById("totalValue");
  var totalCards = document.getElementById("totalCards");
  var avgValue = document.getElementById("avgValue");
  var mostExpensive = document.getElementById("mostExpensive");
  var mostExpensiveDetail = document.getElementById("mostExpensiveDetail");
  var pricingCount = document.getElementById("pricingCount");
  var cardsGrid = document.getElementById("cardsGrid");
  var sortSelect = document.getElementById("sortSelect");
  var viewToggle = document.getElementById("viewToggle");
  var emptyState = document.getElementById("emptyState");
  var logoHomeLink = document.getElementById("logoHomeLink");
  var exampleChipsContainer = document.getElementById("exampleChips");

  // Tab refs
  var tabSearch = document.getElementById("tabSearch");
  var tabCollection = document.getElementById("tabCollection");
  var viewCollection = document.getElementById("viewCollection");
  var collectionSubtitle = document.getElementById("collectionSubtitle");
  var collectionTotalValue = document.getElementById("collectionTotalValue");
  var collectionEmpty = document.getElementById("collectionEmpty");
  var collectionSets = document.getElementById("collectionSets");

  // A curated pool of well-known sets to pick from randomly
  var SET_POOL = [
    "Evolving Skies", "Base Set", "Obsidian Flames", "Prismatic Evolutions",
    "Fossil", "Jungle", "Team Rocket", "Neo Genesis", "Neo Discovery",
    "Expedition Base Set", "Skyridge", "Aquapolis", "Ruby & Sapphire",
    "Dragon", "Hidden Legends", "FireRed & LeafGreen", "Deoxys",
    "Unseen Forces", "Delta Species", "Holon Phantoms",
    "Dragon Frontiers", "Power Keepers", "Diamond & Pearl",
    "Mysterious Treasures", "Secret Wonders", "Majestic Dawn",
    "Stormfront", "Platinum", "Rising Rivals", "Supreme Victors",
    "HeartGold & SoulSilver", "Triumphant", "Call of Legends",
    "Black & White", "Noble Victories", "Dark Explorers",
    "Dragons Exalted", "Boundaries Crossed", "Plasma Storm",
    "Plasma Freeze", "Plasma Blast", "Legendary Treasures",
    "XY", "Flashfire", "Furious Fists", "Phantom Forces",
    "Primal Clash", "Roaring Skies", "Ancient Origins",
    "BREAKthrough", "BREAKpoint", "Steam Siege", "Evolutions",
    "Sun & Moon", "Guardians Rising", "Burning Shadows",
    "Shining Legends", "Crimson Invasion", "Ultra Prism",
    "Forbidden Light", "Celestial Storm", "Lost Thunder",
    "Team Up", "Unbroken Bonds", "Unified Minds",
    "Cosmic Eclipse", "Sword & Shield", "Rebel Clash",
    "Darkness Ablaze", "Vivid Voltage", "Battle Styles",
    "Chilling Reign", "Fusion Strike", "Brilliant Stars",
    "Astral Radiance", "Lost Origin", "Silver Tempest",
    "Crown Zenith", "Scarlet & Violet", "Paldea Evolved",
    "151", "Paradox Rift", "Temporal Forces",
    "Twilight Masquerade", "Shrouded Fable", "Stellar Crown",
    "Surging Sparks"
  ];

  // Modal refs
  var cardModal = document.getElementById("cardModal");
  var cardModalClose = document.getElementById("cardModalClose");
  var modalCardImage = document.getElementById("modalCardImage");
  var modalCardName = document.getElementById("modalCardName");
  var modalCardNumber = document.getElementById("modalCardNumber");
  var modalCardRarity = document.getElementById("modalCardRarity");
  var modalCardPrice = document.getElementById("modalCardPrice");
  var modalCardType = document.getElementById("modalCardType");
  var modalCardTypeText = document.getElementById("modalCardTypeText");
  var modalCardAbilities = document.getElementById("modalCardAbilities");
  var modalAbilitiesList = document.getElementById("modalAbilitiesList");
  var modalCardAttacks = document.getElementById("modalCardAttacks");
  var modalAttacksList = document.getElementById("modalAttacksList");
  var modalCardWeakRes = document.getElementById("modalCardWeakRes");
  var modalWeakResText = document.getElementById("modalWeakResText");
  var modalCardRetreat = document.getElementById("modalCardRetreat");
  var modalRetreatText = document.getElementById("modalRetreatText");
  var modalCardText = document.getElementById("modalCardText");
  var modalCardTextContent = document.getElementById("modalCardTextContent");
  var modalCardArtist = document.getElementById("modalCardArtist");
  var modalArtistText = document.getElementById("modalArtistText");

  // ===== CURRENCY FORMATTER =====
  var fmt = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  // ===== THEME TOGGLE =====
  (function initTheme() {
    var toggle = document.querySelector("[data-theme-toggle]");
    var root = document.documentElement;
    var theme =
      root.getAttribute("data-theme") ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light");
    root.setAttribute("data-theme", theme);

    function updateIcon() {
      if (!toggle) return;
      toggle.innerHTML =
        theme === "dark"
          ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>'
          : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
      toggle.setAttribute(
        "aria-label",
        "Switch to " + (theme === "dark" ? "light" : "dark") + " mode"
      );
    }

    updateIcon();

    if (toggle) {
      toggle.addEventListener("click", function () {
        theme = theme === "dark" ? "light" : "dark";
        root.setAttribute("data-theme", theme);
        updateIcon();
      });
    }
  })();

  // ===== TAB NAVIGATION =====

  function switchTab(tab) {
    activeTab = tab;

    // Update tab buttons
    tabSearch.classList.toggle("active", tab === "search");
    tabSearch.setAttribute("aria-selected", tab === "search" ? "true" : "false");
    tabCollection.classList.toggle("active", tab === "collection");
    tabCollection.setAttribute("aria-selected", tab === "collection" ? "true" : "false");

    // Toggle views — all search-related views
    var searchViews = [
      document.querySelector(".hero-section"),
      emptyState,
      errorState,
      loadingState,
      resultsSection,
      skeletonResults
    ];

    if (tab === "search") {
      viewCollection.classList.add("hidden");
      // Restore the search view state
      document.querySelector(".hero-section").classList.remove("hidden");
      // Show whichever state was last active
      if (currentSet && currentCards.length > 0) {
        resultsSection.classList.remove("hidden");
        emptyState.classList.add("hidden");
      } else if (!loadingState.classList.contains("hidden") || !errorState.classList.contains("hidden")) {
        // Keep loading/error states
      } else {
        emptyState.classList.remove("hidden");
      }
    } else {
      // Hide all search views
      for (var i = 0; i < searchViews.length; i++) {
        if (searchViews[i]) searchViews[i].classList.add("hidden");
      }
      viewCollection.classList.remove("hidden");
      renderCollectionView();
    }
  }

  tabSearch.addEventListener("click", function () {
    switchTab("search");
  });

  tabCollection.addEventListener("click", function () {
    switchTab("collection");
  });

  // ===== HOME BUTTON =====

  function goHome() {
    // Cancel any in-progress fetch
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }

    // Reset state
    currentCards = [];
    rawCardData = [];
    currentSet = null;
    searchInput.value = "";

    // Switch to search tab
    switchTab("search");

    // Hide everything, show empty state
    resultsSection.classList.add("hidden");
    skeletonResults.classList.add("hidden");
    loadingState.classList.add("hidden");
    errorState.classList.add("hidden");
    emptyState.classList.remove("hidden");
    document.querySelector(".hero-section").classList.remove("hidden");

    searchHint.textContent = "Type at least 2 characters to search";
    searchHint.classList.remove("hidden");

    // Scroll to top and focus search
    window.scrollTo({ top: 0, behavior: "smooth" });
    searchInput.focus();

    // Refresh the random chips
    renderRandomChips();
  }

  logoHomeLink.addEventListener("click", function (e) {
    e.preventDefault();
    goHome();
  });

  // ===== LOAD ALL SETS ON STARTUP =====

  function loadAllSets() {
    if (allSets) return Promise.resolve(allSets);
    if (setsLoading) {
      return new Promise(function (resolve) {
        var check = setInterval(function () {
          if (allSets) {
            clearInterval(check);
            resolve(allSets);
          }
        }, 100);
      });
    }

    setsLoading = true;
    return fetch(API_BASE + "/sets")
      .then(function (resp) {
        if (!resp.ok) throw new Error("Failed to load sets");
        return resp.json();
      })
      .then(function (data) {
        allSets = data;
        setsLoading = false;
        return allSets;
      })
      .catch(function (err) {
        setsLoading = false;
        throw err;
      });
  }

  // Pre-load sets
  loadAllSets().catch(function () {
    /* silent — will retry on search */
  });

  // ===== SEARCH SETS (client-side filter) =====

  function searchSets(query) {
    return loadAllSets().then(function (sets) {
      var q = query.toLowerCase().trim();
      var filtered = sets.filter(function (s) {
        return s.name && s.name.toLowerCase().indexOf(q) !== -1;
      });

      // Sort: exact starts first, then by name length (shorter = more relevant)
      filtered.sort(function (a, b) {
        var aStart = a.name.toLowerCase().indexOf(q) === 0 ? 0 : 1;
        var bStart = b.name.toLowerCase().indexOf(q) === 0 ? 0 : 1;
        if (aStart !== bStart) return aStart - bStart;
        return a.name.length - b.name.length;
      });

      return filtered.slice(0, 20);
    });
  }

  // ===== FETCH SET DETAILS + CARD IDs =====

  function fetchSetDetails(setId) {
    return fetch(API_BASE + "/sets/" + encodeURIComponent(setId)).then(
      function (resp) {
        if (!resp.ok) throw new Error("Failed to load set details");
        return resp.json();
      }
    );
  }

  // ===== FETCH INDIVIDUAL CARD WITH PRICING =====

  function fetchCard(cardId, signal) {
    return fetch(API_BASE + "/cards/" + encodeURIComponent(cardId), {
      signal: signal,
    }).then(function (resp) {
      if (!resp.ok) return null;
      return resp.json();
    }).catch(function (err) {
      if (err.name === "AbortError") throw err;
      return null; // Skip failed cards
    });
  }

  // ===== FETCH ALL CARDS IN BATCHES =====

  function fetchAllCardsWithPricing(cardIds, signal) {
    var results = [];
    var totalCount = cardIds.length;
    var completed = 0;

    function processBatch(startIndex) {
      var batch = cardIds.slice(startIndex, startIndex + BATCH_SIZE);
      if (batch.length === 0) return Promise.resolve();

      var promises = batch.map(function (cardId) {
        return fetchCard(cardId, signal).then(function (card) {
          completed++;
          var pct = Math.round((completed / totalCount) * 100);
          loadingText.textContent =
            "Fetching card prices... " + completed + "/" + totalCount;
          loadingBar.style.width = Math.min(pct, 95) + "%";
          if (card) results.push(card);
        });
      });

      return Promise.all(promises).then(function () {
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        return processBatch(startIndex + BATCH_SIZE);
      });
    }

    return processBatch(0).then(function () {
      return results;
    });
  }

  // ===== PRICE CALCULATION =====

  function getCheapestMarketPrice(card) {
    if (!card.pricing || !card.pricing.tcgplayer) {
      return { price: null, variant: null };
    }

    var tp = card.pricing.tcgplayer;
    var cheapest = null;
    var cheapestVariant = null;

    // Check all variant types in tcgplayer pricing
    var variants = ["normal", "holofoil", "reverse-holofoil",
      "1stEditionHolofoil", "1stEditionNormal", "unlimited",
      "unlimitedHolofoil"];

    for (var i = 0; i < variants.length; i++) {
      var v = variants[i];
      if (tp[v] && tp[v].marketPrice != null && tp[v].marketPrice > 0) {
        if (cheapest === null || tp[v].marketPrice < cheapest) {
          cheapest = tp[v].marketPrice;
          cheapestVariant = v;
        }
      }
    }

    // Also check any other keys dynamically
    var keys = Object.keys(tp);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (k === "updated" || k === "unit") continue;
      var obj = tp[k];
      if (obj && typeof obj === "object" && obj.marketPrice != null && obj.marketPrice > 0) {
        if (cheapest === null || obj.marketPrice < cheapest) {
          cheapest = obj.marketPrice;
          cheapestVariant = k;
        }
      }
    }

    return { price: cheapest, variant: cheapestVariant };
  }

  function getAllPriceVariants(card) {
    if (!card.pricing || !card.pricing.tcgplayer) return [];
    var tp = card.pricing.tcgplayer;
    var result = [];
    var keys = Object.keys(tp);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "updated" || k === "unit") continue;
      var obj = tp[k];
      if (obj && typeof obj === "object" && obj.marketPrice != null && obj.marketPrice > 0) {
        result.push({ variant: k, label: formatVariantName(k), price: obj.marketPrice });
      }
    }
    result.sort(function (a, b) { return a.price - b.price; });
    return result;
  }

  function formatVariantName(variant) {
    if (!variant) return "";
    return variant
      .replace(/-/g, " ")
      .replace(/([A-Z])/g, " $1")
      .replace(/^./, function (s) {
        return s.toUpperCase();
      })
      .replace(/1st/g, "1st")
      .trim();
  }

  // ===== SEARCH HANDLERS =====

  function handleSearchInput() {
    clearTimeout(debounceTimer);
    var query = searchInput.value.trim();

    if (query.length < 2) {
      hideDropdown();
      searchHint.textContent = "Type at least 2 characters to search";
      searchHint.classList.remove("hidden");
      return;
    }

    searchHint.classList.add("hidden");
    searchSpinner.classList.remove("hidden");

    debounceTimer = setTimeout(function () {
      performSearch(query);
    }, SEARCH_DEBOUNCE);
  }

  function performSearch(query) {
    searchSets(query)
      .then(function (sets) {
        searchSpinner.classList.add("hidden");

        if (sets.length === 0) {
          showDropdownEmpty('No sets found for "' + query + '"');
          return;
        }

        showDropdownResults(sets);
      })
      .catch(function (err) {
        searchSpinner.classList.add("hidden");
        if (err.name !== "AbortError") {
          showDropdownEmpty("Error searching. Please try again.");
        }
      });
  }

  function showDropdownResults(sets) {
    searchDropdown.innerHTML = "";
    keyboardIndex = -1;

    for (var i = 0; i < sets.length; i++) {
      var s = sets[i];
      var item = document.createElement("div");
      item.className = "dropdown-item";
      item.setAttribute("role", "option");
      item.setAttribute("tabindex", "0");
      item.setAttribute("data-set-index", String(i));

      var logoHtml = s.logo
        ? '<img class="dropdown-logo" src="' +
          escapeHtml(s.logo + ".png") +
          '" alt="" loading="lazy">'
        : '<div class="dropdown-logo" style="background:var(--color-surface-offset);border-radius:var(--radius-sm);"></div>';

      var cardTotal =
        s.cardCount
          ? s.cardCount.total || s.cardCount.official || "?"
          : "?";

      item.innerHTML =
        logoHtml +
        '<div class="dropdown-info">' +
        '<div class="dropdown-name">' +
        escapeHtml(s.name) +
        "</div>" +
        '<div class="dropdown-meta">' +
        escapeHtml(s.id || "") +
        "</div>" +
        "</div>" +
        '<span class="dropdown-cards">' +
        cardTotal +
        " cards</span>";

      (function (setData) {
        item.addEventListener("click", function () {
          selectSet(setData);
        });
        item.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            selectSet(setData);
          }
        });
      })(s);

      searchDropdown.appendChild(item);
    }

    searchDropdown.classList.remove("hidden");
  }

  function showDropdownEmpty(message) {
    searchDropdown.innerHTML =
      '<div class="dropdown-empty">' +
      escapeHtml(message || "No sets found") +
      "</div>";
    searchDropdown.classList.remove("hidden");
  }

  function hideDropdown() {
    searchDropdown.classList.add("hidden");
    keyboardIndex = -1;
  }

  // ===== KEYBOARD NAVIGATION =====

  searchInput.addEventListener("keydown", function (e) {
    if (searchDropdown.classList.contains("hidden")) return;

    var items = searchDropdown.querySelectorAll(".dropdown-item");
    if (!items.length) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      keyboardIndex = Math.min(keyboardIndex + 1, items.length - 1);
      updateKeyboardFocus(items);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      keyboardIndex = Math.max(keyboardIndex - 1, 0);
      updateKeyboardFocus(items);
    } else if (e.key === "Enter" && keyboardIndex >= 0) {
      e.preventDefault();
      items[keyboardIndex].click();
    } else if (e.key === "Escape") {
      hideDropdown();
    }
  });

  function updateKeyboardFocus(items) {
    for (var i = 0; i < items.length; i++) {
      items[i].setAttribute(
        "aria-selected",
        i === keyboardIndex ? "true" : "false"
      );
    }
    if (keyboardIndex >= 0 && items[keyboardIndex]) {
      items[keyboardIndex].scrollIntoView({ block: "nearest" });
    }
  }

  // ===== SET SELECTION =====

  function selectSet(set) {
    currentSet = set;
    hideDropdown();
    searchInput.value = set.name;

    // Hide previous results, show loading
    resultsSection.classList.add("hidden");
    errorState.classList.add("hidden");
    emptyState.classList.add("hidden");
    skeletonResults.classList.remove("hidden");
    loadingState.classList.remove("hidden");
    loadingBar.style.width = "0%";
    loadingText.textContent = "Loading set details...";

    // Cancel any in-progress fetch
    if (activeAbortController) {
      activeAbortController.abort();
    }
    activeAbortController = new AbortController();
    var signal = activeAbortController.signal;

    fetchSetDetails(set.id)
      .then(function (setDetails) {
        if (signal.aborted) return;

        // Merge detailed info into currentSet
        currentSet = Object.assign({}, set, setDetails);

        var cards = setDetails.cards || [];
        if (cards.length === 0) {
          throw new Error("No cards found in this set.");
        }

        var cardIds = cards.map(function (c) {
          return c.id;
        });

        loadingText.textContent =
          "Fetching prices for " + cardIds.length + " cards...";

        return fetchAllCardsWithPricing(cardIds, signal);
      })
      .then(function (cards) {
        if (!cards || signal.aborted) return;

        // Store full raw card data for modal
        rawCardData = cards;
        currentCards = processCards(cards);

        loadingBar.style.width = "100%";
        loadingText.textContent =
          "Processing " + currentCards.length + " cards...";

        return new Promise(function (resolve) {
          setTimeout(resolve, 300);
        });
      })
      .then(function () {
        if (signal.aborted) return;

        loadingState.classList.add("hidden");
        skeletonResults.classList.add("hidden");
        renderResults();
      })
      .catch(function (err) {
        if (err.name === "AbortError") return;

        loadingState.classList.add("hidden");
        skeletonResults.classList.add("hidden");

        errorMessage.textContent =
          err.message || "Failed to fetch card data. Please try again.";
        errorState.classList.remove("hidden");
      });
  }

  function processCards(cards) {
    return cards.map(function (card) {
      var priceInfo = getCheapestMarketPrice(card);
      return {
        id: card.id,
        name: card.name,
        number: card.localId || card.id.split("-").pop(),
        rarity: card.rarity || "Unknown",
        imageSmall: card.image ? card.image + "/low.png" : null,
        marketPrice: priceInfo.price,
        variant: priceInfo.variant,
        variantLabel: formatVariantName(priceInfo.variant),
      };
    });
  }

  // ===== RENDERING =====

  function renderResults() {
    if (!currentSet || !currentCards.length) return;

    // Set info
    if (currentSet.logo) {
      setLogo.src = currentSet.logo + ".png";
      setLogo.alt = currentSet.name + " logo";
      setLogo.style.display = "";
    } else {
      setLogo.style.display = "none";
    }

    setName.textContent = currentSet.name;

    var series = currentSet.serie
      ? currentSet.serie.name || currentSet.serie
      : "";
    setMeta.textContent = series + (series ? " \u00B7 " : "") + currentSet.id;

    // Calculate stats
    var cardsWithPrice = 0;
    var total = 0;
    var expensiveCard = null;
    var expensivePrice = 0;

    for (var i = 0; i < currentCards.length; i++) {
      var c = currentCards[i];
      if (c.marketPrice !== null) {
        cardsWithPrice++;
        total += c.marketPrice;
        if (c.marketPrice > expensivePrice) {
          expensivePrice = c.marketPrice;
          expensiveCard = c;
        }
      }
    }

    totalValue.textContent = fmt.format(total);
    totalCards.textContent = String(currentCards.length);
    avgValue.textContent =
      cardsWithPrice > 0 ? fmt.format(total / cardsWithPrice) : "$0.00";

    if (expensiveCard) {
      mostExpensive.textContent = fmt.format(expensivePrice);
      mostExpensiveDetail.textContent =
        expensiveCard.name + " #" + expensiveCard.number;
    } else {
      mostExpensive.textContent = "-";
      mostExpensiveDetail.textContent = "";
    }

    pricingCount.textContent =
      "Pricing available for " +
      cardsWithPrice +
      "/" +
      currentCards.length +
      " cards";

    renderCards();

    resultsSection.classList.remove("hidden");
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderCards() {
    var sorted = currentCards.slice();
    sortCards(sorted, currentSort);

    cardsGrid.innerHTML = "";

    var fragment = document.createDocumentFragment();

    for (var i = 0; i < sorted.length; i++) {
      var c = sorted[i];
      var item = document.createElement("div");
      item.className = "card-item";
      item.setAttribute("role", "button");
      item.setAttribute("tabindex", "0");
      item.setAttribute("aria-label", "View details for " + c.name);
      item.setAttribute("data-card-id", c.id);

      var collected = isCardCollected(c.id);

      var imgHtml;
      if (c.imageSmall) {
        imgHtml =
          '<img class="card-thumb" src="' +
          escapeHtml(c.imageSmall) +
          '" alt="' +
          escapeHtml(c.name) +
          '" loading="lazy" width="56" height="78">';
      } else {
        imgHtml =
          '<div class="card-thumb-placeholder"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg></div>';
      }

      var priceHtml;
      if (c.marketPrice !== null) {
        priceHtml =
          '<div><div class="card-price">' +
          fmt.format(c.marketPrice) +
          "</div>" +
          (c.variantLabel
            ? '<div class="card-variant">' +
              escapeHtml(c.variantLabel) +
              "</div>"
            : "") +
          "</div>";
      } else {
        priceHtml = '<div class="card-price card-price-na">N/A</div>';
      }

      // Checkbox for collection
      var checkboxHtml =
        '<label class="collect-checkbox" title="' + (collected ? "Remove from" : "Add to") + ' collection">' +
        '<input type="checkbox" class="collect-input" data-card-id="' + escapeHtml(c.id) + '"' +
        (collected ? " checked" : "") + '>' +
        '<span class="collect-mark">' +
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' +
        '</span>' +
        '</label>';

      item.innerHTML =
        checkboxHtml +
        imgHtml +
        '<div class="card-info">' +
        '<div class="card-name" title="' +
        escapeHtml(c.name) +
        '">' +
        escapeHtml(c.name) +
        "</div>" +
        '<div class="card-number">#' +
        escapeHtml(c.number) +
        "</div>" +
        '<div class="card-rarity">' +
        escapeHtml(c.rarity) +
        "</div>" +
        "</div>" +
        priceHtml;

      // Click handler to open modal (on the item, not on checkbox)
      (function (cardId) {
        item.addEventListener("click", function (e) {
          // Don't open modal if clicking the checkbox
          if (e.target.closest(".collect-checkbox")) return;
          openCardModal(cardId);
        });
        item.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === " ") {
            if (e.target.closest(".collect-checkbox")) return;
            e.preventDefault();
            openCardModal(cardId);
          }
        });
      })(c.id);

      fragment.appendChild(item);
    }

    cardsGrid.appendChild(fragment);

    // Attach checkbox change handlers
    var checkboxes = cardsGrid.querySelectorAll(".collect-input");
    for (var j = 0; j < checkboxes.length; j++) {
      (function (cb) {
        cb.addEventListener("change", function (e) {
          e.stopPropagation();
          var cardId = cb.getAttribute("data-card-id");
          toggleCardInCollection(cardId);
          // Update the label title
          var label = cb.closest(".collect-checkbox");
          if (label) {
            label.title = cb.checked ? "Remove from collection" : "Add to collection";
          }
        });
        cb.addEventListener("click", function (e) {
          e.stopPropagation();
        });
      })(checkboxes[j]);
    }
  }

  // ===== CARD MODAL =====

  function findRawCard(cardId) {
    for (var i = 0; i < rawCardData.length; i++) {
      if (rawCardData[i].id === cardId) return rawCardData[i];
    }
    return null;
  }

  function openCardModal(cardId) {
    var card = findRawCard(cardId);
    if (!card) return;

    // Image
    if (card.image) {
      modalCardImage.src = card.image + "/high.png";
      modalCardImage.alt = card.name || "Card image";
      modalCardImage.style.display = "";
    } else {
      modalCardImage.style.display = "none";
    }

    // Name
    modalCardName.textContent = card.name || "Unknown Card";

    // Number
    var num = card.localId || card.id.split("-").pop();
    modalCardNumber.textContent = "#" + num;

    // Rarity
    modalCardRarity.textContent = card.rarity || "Unknown";

    // Price block
    var priceInfo = getCheapestMarketPrice(card);
    var allVariants = getAllPriceVariants(card);
    if (priceInfo.price !== null) {
      var priceHtml = '<div class="modal-price-value">' + fmt.format(priceInfo.price) + '</div>';
      priceHtml += '<div class="modal-price-variant">Cheapest: ' + escapeHtml(formatVariantName(priceInfo.variant)) + '</div>';
      if (allVariants.length > 1) {
        priceHtml += '<div style="margin-top:6px;font-size:var(--text-xs);color:var(--color-text-faint);">';
        for (var v = 0; v < allVariants.length; v++) {
          priceHtml += escapeHtml(allVariants[v].label) + ': ' + fmt.format(allVariants[v].price);
          if (v < allVariants.length - 1) priceHtml += ' &middot; ';
        }
        priceHtml += '</div>';
      }
      modalCardPrice.innerHTML = priceHtml;
      modalCardPrice.classList.remove("hidden");
    } else {
      modalCardPrice.innerHTML = '<div class="modal-price-value" style="color:var(--color-text-faint);">No pricing data</div>';
      modalCardPrice.classList.remove("hidden");
    }

    // Types
    if (card.types && card.types.length > 0) {
      modalCardTypeText.textContent = card.types.join(", ");
      modalCardType.classList.remove("hidden");
    } else if (card.category) {
      modalCardTypeText.textContent = card.category;
      modalCardType.classList.remove("hidden");
    } else {
      modalCardType.classList.add("hidden");
    }

    // Abilities
    if (card.abilities && card.abilities.length > 0) {
      modalAbilitiesList.innerHTML = "";
      for (var a = 0; a < card.abilities.length; a++) {
        var ab = card.abilities[a];
        var abDiv = document.createElement("div");
        abDiv.className = "modal-ability";
        abDiv.innerHTML =
          '<div class="modal-ability-name">' + escapeHtml(ab.name || "") + '</div>' +
          (ab.type ? '<div class="modal-ability-type">' + escapeHtml(ab.type) + '</div>' : '') +
          (ab.effect ? '<div class="modal-ability-text">' + escapeHtml(ab.effect) + '</div>' : '');
        modalAbilitiesList.appendChild(abDiv);
      }
      modalCardAbilities.classList.remove("hidden");
    } else {
      modalCardAbilities.classList.add("hidden");
    }

    // Attacks
    if (card.attacks && card.attacks.length > 0) {
      modalAttacksList.innerHTML = "";
      for (var atk = 0; atk < card.attacks.length; atk++) {
        var attack = card.attacks[atk];
        var atkDiv = document.createElement("div");
        atkDiv.className = "modal-attack";

        var costText = "";
        if (attack.cost && attack.cost.length > 0) {
          costText = attack.cost.join(", ");
        }

        atkDiv.innerHTML =
          '<div class="modal-attack-header">' +
            '<span class="modal-attack-name">' + escapeHtml(attack.name || "") + '</span>' +
            (attack.damage ? '<span class="modal-attack-damage">' + escapeHtml(attack.damage) + '</span>' : '') +
          '</div>' +
          (costText ? '<div class="modal-attack-cost">Cost: ' + escapeHtml(costText) + '</div>' : '') +
          (attack.effect ? '<div class="modal-attack-text">' + escapeHtml(attack.effect) + '</div>' : '');
        modalAttacksList.appendChild(atkDiv);
      }
      modalCardAttacks.classList.remove("hidden");
    } else {
      modalCardAttacks.classList.add("hidden");
    }

    // Weaknesses / Resistances
    var weakResText = "";
    if (card.weaknesses && card.weaknesses.length > 0) {
      var wParts = card.weaknesses.map(function (w) {
        return (w.type || "") + " " + (w.value || "");
      });
      weakResText += "Weakness: " + wParts.join(", ");
    }
    if (card.resistances && card.resistances.length > 0) {
      var rParts = card.resistances.map(function (r) {
        return (r.type || "") + " " + (r.value || "");
      });
      if (weakResText) weakResText += "  |  ";
      weakResText += "Resistance: " + rParts.join(", ");
    }
    if (weakResText) {
      modalWeakResText.textContent = weakResText;
      modalCardWeakRes.classList.remove("hidden");
    } else {
      modalCardWeakRes.classList.add("hidden");
    }

    // Retreat cost
    if (card.retreat != null) {
      var retreatVal = typeof card.retreat === "number" ? card.retreat : (Array.isArray(card.retreat) ? card.retreat.length : card.retreat);
      modalRetreatText.textContent = String(retreatVal);
      modalCardRetreat.classList.remove("hidden");
    } else {
      modalCardRetreat.classList.add("hidden");
    }

    // Card text (description/flavor text)
    var cardText = "";
    if (card.description) {
      cardText = card.description;
    } else if (card.effect) {
      cardText = card.effect;
    }
    if (cardText) {
      modalCardTextContent.textContent = cardText;
      modalCardText.classList.remove("hidden");
    } else {
      modalCardText.classList.add("hidden");
    }

    // Illustrator
    if (card.illustrator) {
      modalArtistText.textContent = card.illustrator;
      modalCardArtist.classList.remove("hidden");
    } else {
      modalCardArtist.classList.add("hidden");
    }

    // Show the modal
    cardModal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeCardModal() {
    cardModal.classList.add("hidden");
    document.body.style.overflow = "";
  }

  // Modal close handlers
  cardModalClose.addEventListener("click", closeCardModal);

  cardModal.addEventListener("click", function (e) {
    if (e.target === cardModal) {
      closeCardModal();
    }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !cardModal.classList.contains("hidden")) {
      closeCardModal();
    }
  });

  // ===== COLLECTION VIEW =====

  function renderCollectionView() {
    var coll = getCollection();
    var allCards = Object.values(coll);

    // Update subtitle
    collectionSubtitle.textContent = allCards.length + " card" + (allCards.length !== 1 ? "s" : "") + " collected";

    // Calculate total value
    var grandTotal = 0;
    for (var t = 0; t < allCards.length; t++) {
      if (allCards[t].marketPrice) grandTotal += allCards[t].marketPrice;
    }
    collectionTotalValue.textContent = fmt.format(grandTotal);

    if (allCards.length === 0) {
      collectionEmpty.classList.remove("hidden");
      collectionSets.classList.add("hidden");
      return;
    }

    collectionEmpty.classList.add("hidden");
    collectionSets.classList.remove("hidden");

    // Group by set
    var setGroups = {};
    for (var i = 0; i < allCards.length; i++) {
      var card = allCards[i];
      var sid = card.setId || "unknown";
      if (!setGroups[sid]) {
        setGroups[sid] = {
          setId: sid,
          setName: card.setName || sid,
          setLogo: card.setLogo || null,
          cards: [],
          totalValue: 0
        };
      }
      setGroups[sid].cards.push(card);
      if (card.marketPrice) setGroups[sid].totalValue += card.marketPrice;
    }

    // Sort sets by name
    var setList = Object.values(setGroups);
    setList.sort(function (a, b) {
      return (a.setName || "").localeCompare(b.setName || "");
    });

    collectionSets.innerHTML = "";
    var fragment = document.createDocumentFragment();

    for (var s = 0; s < setList.length; s++) {
      var group = setList[s];
      var setBlock = document.createElement("div");
      setBlock.className = "coll-set-block";

      // Sort cards by number
      group.cards.sort(function (a, b) {
        return naturalCompare(a.number || "", b.number || "");
      });

      var logoHtml = group.setLogo
        ? '<img class="coll-set-logo" src="' + escapeHtml(group.setLogo) + '" alt="" loading="lazy">'
        : '';

      setBlock.innerHTML =
        '<div class="coll-set-header" role="button" tabindex="0" data-set-id="' + escapeHtml(group.setId) + '">' +
          '<div class="coll-set-info">' +
            logoHtml +
            '<div>' +
              '<div class="coll-set-name">' + escapeHtml(group.setName) + '</div>' +
              '<div class="coll-set-count">' + group.cards.length + ' card' + (group.cards.length !== 1 ? 's' : '') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="coll-set-right">' +
            '<span class="coll-set-value">' + fmt.format(group.totalValue) + '</span>' +
            '<svg class="coll-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>' +
          '</div>' +
        '</div>' +
        '<div class="coll-set-cards hidden"></div>';

      // Toggle expand
      var header = setBlock.querySelector(".coll-set-header");
      (function (block) {
        header.addEventListener("click", function () {
          var cardsDiv = block.querySelector(".coll-set-cards");
          var chev = block.querySelector(".coll-chevron");
          cardsDiv.classList.toggle("hidden");
          chev.classList.toggle("expanded");
        });
        header.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            var cardsDiv = block.querySelector(".coll-set-cards");
            var chev = block.querySelector(".coll-chevron");
            cardsDiv.classList.toggle("hidden");
            chev.classList.toggle("expanded");
          }
        });
      })(setBlock);

      // Render cards inside
      var cardsContainer = setBlock.querySelector(".coll-set-cards");
      for (var ci = 0; ci < group.cards.length; ci++) {
        var cc = group.cards[ci];
        var cardEl = document.createElement("div");
        cardEl.className = "coll-card-item";

        var cardImgHtml = cc.imageSmall
          ? '<img class="coll-card-thumb" src="' + escapeHtml(cc.imageSmall) + '" alt="' + escapeHtml(cc.name) + '" loading="lazy">'
          : '<div class="coll-card-thumb-placeholder"></div>';

        var cardPriceHtml = cc.marketPrice != null
          ? '<span class="coll-card-price">' + fmt.format(cc.marketPrice) + '</span>'
          : '<span class="coll-card-price coll-card-price-na">N/A</span>';

        cardEl.innerHTML =
          cardImgHtml +
          '<div class="coll-card-info">' +
            '<div class="coll-card-name">' + escapeHtml(cc.name) + '</div>' +
            '<div class="coll-card-meta">#' + escapeHtml(cc.number || "") + ' &middot; ' + escapeHtml(cc.rarity || "") + '</div>' +
          '</div>' +
          cardPriceHtml +
          '<button class="coll-card-remove" title="Remove from collection" data-card-id="' + escapeHtml(cc.id) + '">' +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
          '</button>';

        cardsContainer.appendChild(cardEl);
      }

      // Attach remove handlers
      var removeBtns = setBlock.querySelectorAll(".coll-card-remove");
      for (var ri = 0; ri < removeBtns.length; ri++) {
        (function (btn) {
          btn.addEventListener("click", function (e) {
            e.stopPropagation();
            var cardId = btn.getAttribute("data-card-id");
            toggleCardInCollection(cardId);
            // Re-render collection view
            renderCollectionView();
            // Also update card grid checkboxes if visible
            updateCardGridCheckboxes();
          });
        })(removeBtns[ri]);
      }

      fragment.appendChild(setBlock);
    }

    collectionSets.appendChild(fragment);
  }

  function updateCardGridCheckboxes() {
    var checkboxes = cardsGrid.querySelectorAll(".collect-input");
    for (var i = 0; i < checkboxes.length; i++) {
      var cardId = checkboxes[i].getAttribute("data-card-id");
      checkboxes[i].checked = isCardCollected(cardId);
    }
  }

  // ===== SORTING =====

  function sortCards(cards, sortKey) {
    cards.sort(function (a, b) {
      switch (sortKey) {
        case "price-desc":
          return (b.marketPrice || 0) - (a.marketPrice || 0);
        case "price-asc":
          return (a.marketPrice || 0) - (b.marketPrice || 0);
        case "number-asc":
          return naturalCompare(a.number, b.number);
        case "number-desc":
          return naturalCompare(b.number, a.number);
        case "name-asc":
          return (a.name || "").localeCompare(b.name || "");
        default:
          return 0;
      }
    });
  }

  function naturalCompare(a, b) {
    var ax = parseInt(a, 10);
    var bx = parseInt(b, 10);
    if (!isNaN(ax) && !isNaN(bx)) return ax - bx;
    return String(a).localeCompare(String(b));
  }

  // ===== UTILITY =====

  function escapeHtml(str) {
    if (!str) return "";
    var div = document.createElement("div");
    div.appendChild(document.createTextNode(str));
    return div.innerHTML;
  }

  // ===== EVENT LISTENERS =====

  searchInput.addEventListener("input", handleSearchInput);

  document.addEventListener("click", function (e) {
    if (
      !searchInput.contains(e.target) &&
      !searchDropdown.contains(e.target)
    ) {
      hideDropdown();
    }
  });

  sortSelect.addEventListener("change", function () {
    currentSort = this.value;
    renderCards();
  });

  viewToggle.addEventListener("click", function () {
    isGridView = !isGridView;
    cardsGrid.classList.toggle("view-list", !isGridView);
    this.innerHTML = isGridView
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>Grid'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>List';
  });

  // ===== RANDOM SET CHIPS =====

  function shuffleArray(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = a[i];
      a[i] = a[j];
      a[j] = tmp;
    }
    return a;
  }

  function renderRandomChips() {
    var picks = shuffleArray(SET_POOL).slice(0, 6);
    exampleChipsContainer.innerHTML = "";
    for (var i = 0; i < picks.length; i++) {
      var btn = document.createElement("button");
      btn.className = "example-chip";
      btn.setAttribute("data-query", picks[i]);
      btn.textContent = picks[i];
      (function (query) {
        btn.addEventListener("click", function () {
          triggerChipSearch(query);
        });
      })(picks[i]);
      exampleChipsContainer.appendChild(btn);
    }
  }

  function triggerChipSearch(query) {
    searchInput.value = query;
    searchInput.focus();

    // Wait for sets to load, then find and directly select the matching set
    loadAllSets().then(function (sets) {
      var q = query.toLowerCase().trim();
      var match = null;

      // First try exact match
      for (var i = 0; i < sets.length; i++) {
        if (sets[i].name && sets[i].name.toLowerCase() === q) {
          match = sets[i];
          break;
        }
      }

      // Fall back to starts-with or contains
      if (!match) {
        for (var j = 0; j < sets.length; j++) {
          if (sets[j].name && sets[j].name.toLowerCase().indexOf(q) !== -1) {
            match = sets[j];
            break;
          }
        }
      }

      if (match) {
        selectSet(match);
      } else {
        // If no exact match found, show the dropdown so user can pick
        performSearch(query);
      }
    }).catch(function () {
      performSearch(query);
    });
  }

  // Initialize
  renderRandomChips();
  updateCollectionBadge();
  searchInput.focus();
})();
