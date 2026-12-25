import { $createElement } from '../../utils/index';

const SNOWFLAKE_COUNTS = [0, 50, 100, 150];
const STORAGE_KEY = 'let_it_snow';

function supportsWebGL2() {
  const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, depth: false });
  if (!gl) {
    return false;
  }
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return true;
}

export function letItSnow() {
  const currentDate = new Date();
  const month = currentDate.getMonth();
  const year = currentDate.getFullYear();
  const startDate = new Date(([0, 1].includes(month) ? year - 1 : year), 11, 5); // December 5
  const endDate = new Date((month === 11 ? year + 1 : year), 1, 20); // February 20

  if (currentDate < startDate || currentDate >= endDate) {
    return;
  }
  if (!supportsWebGL2()) {
    return;
  }

  const saved = localStorage.getItem(STORAGE_KEY);
  let level = saved === 'true' ? 1 : Number(saved);

  if (!SNOWFLAKE_COUNTS[level]) {
    level = 0;
  }

  let loading = false;

  const button = $createElement('button', {
    class: 'circ-btn let-it-snow-btn'
  }, {
    html: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 512 512"><path fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" d="M256 32v448m57.72-400A111.47 111.47 0 0 1 256 96a111.47 111.47 0 0 1-57.72-16m0 352a112.11 112.11 0 0 1 115.44 0m136.27-288L62.01 368m375.26-150a112.09 112.09 0 0 1-57.71-100M74.73 294a112.09 112.09 0 0 1 57.71 100M62.01 144l387.98 224M74.73 218a112.09 112.09 0 0 0 57.71-100m304.83 176a112.09 112.09 0 0 0-57.71 100"/></svg>`
  });

  if (month === 11) {
    button.classList.add('has-hat');
  }

  const hint = $createElement('span', { class: 'snow-hint', 'aria-hidden': 'true' });
  const label = browser.i18n.getMessage('snow_tooltip');
  button.setAttribute('aria-label', label);
  hint.textContent = label;
  button.append(hint);
  window.aside_controls.append(button);

  function updateButton() {
    button.dataset.level = level;
    button.classList.toggle('is-active', level > 0);
  }

  function handleSnowError(error) {
    console.warn('Snow initialization failed', error);
    window.snowInstance = null;
    level = 0;
    updateButton();
  }

  async function applyLevel() {
    if (!level) {
      window.snowInstance?.destroy();
      window.snowInstance = null;
    } else if (window.snowInstance) {
      window.snowInstance.setTotal(SNOWFLAKE_COUNTS[level]);
    } else if (!loading) {
      loading = true;
      try {
        const { default: Snow } = await import(/* webpackChunkName: "snow" */'./snow.js');
        if (!level) {
          return;
        }

        window.snowInstance = new Snow({
          total: SNOWFLAKE_COUNTS[level],
          capacity: SNOWFLAKE_COUNTS[3],
          image: '/img/snowflake.webp',
          onError: handleSnowError
        });
      } catch (error) {
        handleSnowError(error);
      } finally {
        loading = false;
      }
    }
  }

  button.addEventListener('click', () => {
    level = (level + 1) % SNOWFLAKE_COUNTS.length;

    level
      ? localStorage.setItem(STORAGE_KEY, level)
      : localStorage.removeItem(STORAGE_KEY);

    updateButton();
    applyLevel();
  });

  updateButton();

  if (level) {
    window.requestIdleCallback(applyLevel);
  }
}
