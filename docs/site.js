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
const steps = [...document.querySelectorAll('.steps details')];
const tour = find('#tour');
const image = find('#full img');
const progress = find('.track');
const duration = 8500;
progress.style.setProperty('--duration', duration + 'ms');
let preview = 0;
let current = 0;
let fromPreview = false;
let timer;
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
/** Start a fresh interval on each slide. Stop on the final export. */
function play(active) {
    window.clearTimeout(timer);
    timer = undefined;
    progress.classList.remove('playing');
    find('#playback').setAttribute('aria-label', active ? 'Pause tour' : 'Play tour');
    document.querySelector('#playback use').setAttribute('href', active ? '#pause' : '#play');
    if (!active)
        return;
    void progress.offsetWidth;
    progress.classList.add('playing');
    timer = window.setTimeout(() => {
        if (current === steps.length - 1)
            play(false);
        else
            show(current + 1, true);
    }, duration);
}
/** Manual navigation always pauses so a visitor can read at their own pace. */
function show(index, autoplay = false) {
    current = (index + steps.length) % steps.length;
    const step = steps[current];
    display(image, current);
    find('#full').href = image.src;
    find('#counter').textContent = '0' + (current + 1) + ' / 0' + steps.length;
    find('#scene-title').textContent = step.querySelector('summary').textContent;
    find('.caption p').textContent = step.querySelector('p').textContent;
    play(autoplay);
}
find('#start').onclick = () => {
    fromPreview = false;
    show(0, !reducedMotion.matches);
    tour.showModal();
};
find('#enlarge').onclick = () => {
    fromPreview = true;
    show(preview);
    tour.showModal();
};
find('#exit').onclick = () => tour.close();
find('#back').onclick = () => show(current - 1);
find('#next').onclick = () => show(current + 1);
find('#playback').onclick = () => {
    if (!timer && current === steps.length - 1)
        show(0, true);
    else
        play(!timer);
};
find('#full').onclick = () => play(false);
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
    play(false);
    if (fromPreview)
        steps[current].open = true;
};
export {};
