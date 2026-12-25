const REPO = 'Ayush8512/mydrivesystem-';
const RELEASES_URL = `https://github.com/${REPO}/releases`;

function formatSize(bytes) {
  const mb = Number(bytes || 0) / (1024 * 1024);
  return mb > 0 ? `${mb.toFixed(1)} MB` : '';
}

function setupInteractions() {
  const toggleBtn = document.getElementById('menu-toggle');
  const navLinks = document.getElementById('nav-links');
  if (toggleBtn && navLinks) {
    toggleBtn.addEventListener('click', () => {
      const open = navLinks.classList.toggle('open');
      toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    navLinks.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        navLinks.classList.remove('open');
        toggleBtn.setAttribute('aria-expanded', 'false');
      });
    });
  }

  const items = document.querySelectorAll('.acc-item');
  items.forEach((item) => {
    const trigger = item.querySelector('.acc-trigger');
    const icon = item.querySelector('.acc-icon');
    if (!trigger) return;
    trigger.addEventListener('click', () => {
      const willOpen = !item.classList.contains('is-open');
      items.forEach((other) => {
        other.classList.remove('is-open');
        const btn = other.querySelector('.acc-trigger');
        const ic = other.querySelector('.acc-icon');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        if (ic) ic.textContent = '+';
      });
      if (willOpen) {
        item.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        if (icon) icon.textContent = '−';
      }
    });
  });
}

async function hydrateLatestRelease() {
  const statusEl = document.getElementById('release-status');
  const tagEl = document.getElementById('latest-tag');
  const exeBtn = document.getElementById('btn-win-exe');
  const appxBtn = document.getElementById('btn-win-appx');
  const apkBtn = document.getElementById('btn-android-apk');
  const winMeta = document.getElementById('win-meta');
  const apkMeta = document.getElementById('apk-meta');

  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=5`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const releases = await res.json();
    if (!Array.isArray(releases) || releases.length === 0) {
      throw new Error('No releases published yet');
    }

    const latest = releases[0];
    if (tagEl && latest.tag_name) tagEl.textContent = latest.tag_name;

    let exeAsset = null;
    let appxAsset = null;
    let apkAsset = null;

    for (const rel of releases) {
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      if (!exeAsset) {
        exeAsset = assets.find((a) => a.name.toLowerCase().endsWith('.exe'));
      }
      if (!appxAsset) {
        appxAsset = assets.find((a) => a.name.toLowerCase().endsWith('.appx'));
      }
      if (!apkAsset) {
        apkAsset = assets.find((a) => a.name.toLowerCase().endsWith('.apk'));
      }
    }

    if (exeAsset && exeBtn) {
      exeBtn.href = exeAsset.browser_download_url;
      exeBtn.textContent = `Download ${exeAsset.name}`;
      if (winMeta) winMeta.textContent = `${latest.tag_name} • ${formatSize(exeAsset.size)}`;
    }
    if (appxAsset && appxBtn) {
      appxBtn.href = appxAsset.browser_download_url;
    } else if (appxBtn) {
      appxBtn.style.display = 'none';
    }

    if (apkAsset && apkBtn) {
      apkBtn.href = apkAsset.browser_download_url;
      apkBtn.textContent = `Download ${apkAsset.name}`;
      if (apkMeta) apkMeta.textContent = `${latest.tag_name} • ${formatSize(apkAsset.size)}`;
    } else if (apkBtn) {
      apkBtn.href = `${RELEASES_URL}/latest`;
    }

    if (statusEl) {
      statusEl.textContent = apkAsset
        ? `Live downloads linked directly from GitHub Release ${latest.tag_name}.`
        : `Desktop installer linked from GitHub Release ${latest.tag_name}. Local APK & Setup v1.6.1 are also available in repo release builds.`;
    }
  } catch {
    if (statusEl) {
      statusEl.innerHTML = `Downloads open via <a href="${RELEASES_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline">GitHub Releases (${REPO})</a>.`;
    }
  }
}

setupInteractions();
hydrateLatestRelease();
