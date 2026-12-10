(() => {
  const starlight = document.getElementById('starlight');
  const motion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');

  starlight.addEventListener('pointermove', (event) => {
    if (!motion.matches || event.pointerType === 'touch') return;
    const bounds = starlight.getBoundingClientRect();
    const horizontal = (event.clientX - bounds.left) / bounds.width - .5;
    const vertical = (event.clientY - bounds.top) / bounds.height - .5;
    starlight.style.setProperty('--star-x', `${horizontal * 16}px`);
    starlight.style.setProperty('--star-y', `${vertical * 12}px`);
  });

  function resetStars() {
    starlight.style.removeProperty('--star-x');
    starlight.style.removeProperty('--star-y');
  }

  starlight.addEventListener('pointerleave', resetStars);
  motion.addEventListener('change', resetStars);
})();
