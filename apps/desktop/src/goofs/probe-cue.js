function probeCue(root, cue, previous) {
  const clean = text => text.replace(/\s+/g, " ").trim();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let target;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof HTMLElement && node.checkVisibility({opacityProperty:true, visibilityProperty:true})
        && clean(node.innerText).includes(clean(cue.text))) target = node;
  }
  if (!target) return {failure:"missing"};
  const range = document.createRange();
  range.selectNodeContents(target);
  const popped = cue.pop && scaleEntrance();
  for (let node = target; node; node = node.parentElement) {
    if (Number(getComputedStyle(node).opacity) < .5) return {failure:"missing"};
  }
  const rect = range.getBoundingClientRect();
  if (rect.left < -1 || rect.top < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1
      || !rect.width || !rect.height) return {failure:"clipped"};
  const minimum = cue.large ? 48 : 24;
  if (parseFloat(getComputedStyle(target).fontSize) < minimum || rect.height < minimum * .8)
    return {failure:"size"};
  if (cue.color) {
    const rgb = cue.color.slice(1).match(/../g).map(hex => parseInt(hex,16));
    if (getComputedStyle(target).color !== `rgb(${rgb.join(", ")})`) return {failure:"color"};
  }
  if (cue.pop && !popped) return {failure:"pop"};
  const meter = cue.bar && root.querySelector('[role="meter"]');
  const track = meter && meter.checkVisibility({opacityProperty:true, visibilityProperty:true})
    && meter.getBoundingClientRect();
  const bar = track && [track.x, track.y, track.width, track.height].map(Math.round);
  return {bar, bounds:[rect.left, rect.top, rect.right, rect.bottom].map(Math.round)};

  function scaleEntrance() {
    // Seek the cue's own animation, independent of headless Chromium's frame scheduling.
    for (const animation of document.getAnimations()) {
      const effect = animation.effect;
      if (previous.has(animation) || !effect?.target?.contains(target) || animation.playState === "paused") continue;
      const {duration,delay} = effect.getComputedTiming();
      if (duration < 80 || duration > 2000 || delay < 0 || delay > 500) continue;
      const saved = animation.currentTime;
      const sizes = [0, .25, .5, .75, .99].map(t => {
        animation.currentTime = delay + duration * t;
        return range.getBoundingClientRect();
      });
      if (sizes.some(r => r.width > sizes[0].width * 1.1 && r.height > sizes[0].height * 1.1)) return true;
      animation.currentTime = saved;
    }
    return false;
  }
}