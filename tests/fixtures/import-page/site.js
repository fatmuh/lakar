const flat = document.getElementById('flat').getContext('2d');
flat.fillStyle = '#0f766e';
flat.fillRect(0, 0, 100, 60);
const gl = document.getElementById('gl').getContext('webgl');
if (gl) {
  const draw = () => { gl.clearColor(0.145, 0.388, 0.922, 1); gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(draw); };
  draw();
}
document.getElementById('made').innerHTML = '<p>Written by a script</p>';
customElements.define('x-card', class extends HTMLElement {
  constructor() { super(); this.attachShadow({ mode: 'closed' }).innerHTML = '<style>p{margin:0;font-weight:700}</style><p>Inside a closed root</p>'; }
});

// Shown only while it is in the window, as many sites do.
new IntersectionObserver((list) => list.forEach((e) => e.target.classList.toggle('on', e.isIntersecting))).observe(document.querySelector('.seen'));
// A framework that takes over after every file has arrived.
setTimeout(() => { document.getElementById('late').innerHTML = '<p>Ready</p>'; }, 600);
