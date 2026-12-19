const find = (selector) => document.querySelector(selector);
const menu = find('#menu');
const expanded = () => menu.getAttribute('aria-expanded') === 'true';
const toggleMenu = (open) => menu.setAttribute('aria-expanded', String(open));
menu.onclick = () => toggleMenu(!expanded());
document.addEventListener('click', (event) => {
    if (!menu.contains(event.target))
        toggleMenu(false);
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && expanded()) {
        toggleMenu(false);
        menu.focus();
    }
});
/** Open the relevant answer even when the browser loads directly at the anchor. */
function revealAnswer() {
    if (location.hash === '#privacy')
        find('#privacy').open = true;
}
window.addEventListener('hashchange', revealAnswer);
find('a[href="#privacy"]').onclick = () => {
    find('#privacy').open = true;
};
revealAnswer();
const sound = find('#sound');
const track = find('audio');
const soundState = find('#sound-state');
track.volume = 0.45;
sound.onclick = async () => {
    if (!track.paused)
        return track.pause();
    try {
        await track.play();
    }
    catch {
        soundState.textContent = 'Retry sound';
    }
};
track.onplay = track.onpause = () => {
    sound.setAttribute('aria-pressed', String(!track.paused));
    soundState.textContent = track.paused ? 'Sound off' : 'Sound on';
};
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
if (!reducedMotion.matches) {
    const sky = find('.sky');
    for (let i = 0; i < 76; i++) {
        const star = document.createElement('i');
        const size = Math.random() * 1.8 + 0.5;
        Object.assign(star.style, {
            width: size + 'px',
            height: size + 'px',
            left: Math.random() * 100 + '%',
            top: Math.random() * 44 + '%',
            animationDelay: -Math.random() * 8 + 's',
            animationDuration: 2 + Math.random() * 5 + 's',
        });
        sky.append(star);
    }
}
// Desktop follows the pointer slightly. On narrow screens, scroll the scene
// itself so its links stay attached to the illustrated objects.
const view = find('.panorama');
const desk = find('.desk');
const left = find('#pan-left');
const right = find('#pan-right');
const wide = matchMedia('(min-width: 761px) and (pointer: fine)');
find('.hero').onpointermove = (event) => {
    if (!wide.matches || reducedMotion.matches)
        return;
    const bounds = view.getBoundingClientRect();
    desk.style.setProperty('--drift-x', (bounds.width / 2 - event.clientX) * 0.01 + 'px');
    desk.style.setProperty('--drift-y', (bounds.height / 2 - (event.clientY - bounds.top)) * 0.01 + 'px');
};
find('.hero').onpointerleave = () => {
    desk.style.removeProperty('--drift-x');
    desk.style.removeProperty('--drift-y');
};
// Each illustrated object is also a CSS scroll snap point. Outer objects
// may be centered before the scroller reaches its physical boundary.
const stops = [find('.cards'), find('.machine'), find('.pages')];
function snapPoint(spot) {
    const centered = spot.offsetLeft + (spot.offsetWidth - view.clientWidth) / 2;
    return Math.max(0, Math.min(centered, view.scrollWidth - view.clientWidth));
}
/** Navigate between the cards, typewriter and manuscript on phones. */
function pan(direction) {
    const center = snapPoint(stops[1]);
    const offset = view.scrollLeft - center;
    let target = center;
    if (direction < 0 && offset <= 1)
        target = snapPoint(stops[0]);
    if (direction > 0 && offset >= -1)
        target = snapPoint(stops[2]);
    view.scrollTo({ left: target, behavior: !direction || reducedMotion.matches ? 'instant' : 'smooth' });
}
function updateArrows() {
    left.disabled = view.scrollLeft <= snapPoint(stops[0]) + 1;
    right.disabled = view.scrollLeft >= snapPoint(stops[2]) - 1;
}
left.onclick = () => pan(-1);
right.onclick = () => pan(1);
view.onscroll = updateArrows;
if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
        if (matchMedia('(max-width: 760px)').matches)
            pan(0);
        updateArrows();
    }).observe(view);
}
const steps = [...document.querySelectorAll('.steps details')];
const tour = find('#tour');
const image = find('#full img');
let preview = 0;
let current = 0;
let fromPreview = false;
/** Keep the image, alt text and caption together in both presentations. */
function display(target, index) {
    const { image, alt } = steps[index].dataset;
    target.src = 'images/' + image + '.webp';
    target.alt = alt;
}
steps.forEach((step, index) => {
    step.ontoggle = () => {
        if (!step.open)
            return;
        display(find('#enlarge img'), index);
        preview = index;
    };
});
/** Show one step, keeping navigation within the tour's boundaries. */
function show(index) {
    current = Math.max(0, Math.min(index, steps.length - 1));
    const step = steps[current];
    display(image, current);
    find('#full').href = image.src;
    find('#counter').textContent = `${current + 1} / ${steps.length}`;
    find('#scene-title').textContent = step.querySelector('summary').textContent;
    find('.caption p').textContent = step.querySelector('p').textContent;
    find('#back').disabled = current === 0;
    const label = current === steps.length - 1 ? 'Finish' : 'Next';
    find('#next span').textContent = label;
    find('#next').setAttribute('aria-label', label);
}
function openTour(index, openedFromPreview = false) {
    fromPreview = openedFromPreview;
    show(index);
    tour.showModal();
}
find('#start').onclick = () => openTour(0);
find('#enlarge').onclick = () => openTour(preview, true);
document.querySelectorAll('[data-tour]').forEach((button) => {
    button.onclick = () => {
        const index = steps.findIndex((step) => step.dataset.image === button.dataset.tour);
        if (index !== -1)
            openTour(index);
    };
});
find('#exit').onclick = () => tour.close();
find('#back').onclick = () => show(current - 1);
find('#next').onclick = () => {
    if (current === steps.length - 1)
        tour.close();
    else
        show(current + 1);
};
tour.onkeydown = (event) => {
    if (event.key === 'ArrowLeft')
        show(current - 1);
    if (event.key === 'ArrowRight')
        show(current + 1);
};
tour.onclick = (event) => {
    if (event.target !== tour)
        return;
    const bounds = tour.getBoundingClientRect();
    if (event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom)
        tour.close();
};
tour.onclose = () => {
    if (fromPreview)
        steps[current].open = true;
};
export {};
