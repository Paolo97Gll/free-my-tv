'use strict';
/*
 * HDMI-CEC, where the PC has it: the kernel's /dev/cecN, through cec-ctl (v4l-utils).
 *
 * Once the PC has a CEC address, the TV sends it its remote's keys, and the kernel turns them into key presses (its
 * rc-cec keymap: the arrows, OK, Back...; linux/udev fixes OK, Return...), so the home screen and the apps it
 * opens take the TV's remote with nothing more here. This only claims that address (as a playback device named Free
 * My TV) whenever a CEC device shows up, and turns the TV on and onto the PC at start.
 *
 * Over DisplayPort, CEC needs an adapter that carries it (DP CEC tunneling: Intel, AMD and nouveau drivers; adapters
 * with a Parade PS176/PS186 or MegaChips 2900 chip). Its /dev/cecN only exists while the TV is on (it goes ~1 s after
 * the TV's hotplug drops, unless drm_dp_cec_unregister_delay keeps it; linux/install.sh sets that). No /dev/cecN:
 * nothing here runs, and the controller still does everything.
 */
const fs = require('fs');
const {execFile} = require('child_process');

const NAME = 'Free My TV';   // what the TV's input list shows (14 characters at most)
let present = null;          // the device configured last, or null
let timer = null;

function device() {
  let names = [];
  try { names = fs.readdirSync('/dev').filter((n) => /^cec\d+$/.test(n)).sort(); } catch (e) { /* not Linux */ }
  return names.length ? '/dev/' + names[0] : null;
}

function cecCtl(dev, args, done) {
  execFile('cec-ctl', ['-d', dev].concat(args), {timeout: 10000}, (err, stdout) => {
    if (done) done(err ? null : String(stdout));
  });
}

/** The PC's own physical address ("2.0.0.0"), from cec-ctl's report of the device. */
function physical(report) {
  const m = /Physical Address\s*:\s*([0-9a-f]\.[0-9a-f]\.[0-9a-f]\.[0-9a-f])/i.exec(report || '');
  return m && m[1] !== 'f.f.f.f' ? m[1] : '';
}

/** A playback device with our name; then, at start only, the TV on and showing the PC. */
function configure(dev, wake) {
  cecCtl(dev, ['--playback', '--osd-name', NAME], (report) => {
    if (report === null) { present = null; return; }   // asked again at the next look
    if (!wake) return;
    const address = physical(report);
    cecCtl(dev, ['--to', '0', '--image-view-on'], () => {
      if (address) cecCtl(dev, ['--to', '15', '--active-source', 'phys-addr=' + address]);
    });
  });
}

/** Looks for a CEC device every few seconds, and claims an address on each new one. */
function start() {
  if (timer) return;
  let first = true;
  function look() {
    const dev = device();
    if (dev && dev !== present) {
      present = dev;
      configure(dev, first);
    } else if (!dev) {
      present = null;
    }
    first = false;
  }
  look();
  timer = setInterval(look, 5000);
}

module.exports = {start};
