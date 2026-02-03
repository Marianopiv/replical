const DEFAULT_DATA = {
  templates: []
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(DEFAULT_DATA, (data) => {
    if (!data || !Array.isArray(data.templates)) {
      chrome.storage.local.set(DEFAULT_DATA);
    }
  });
});