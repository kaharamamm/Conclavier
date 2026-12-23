// The real app (workspace/main.mjs) for a live check, with every window of
// it shown far outside the screens, with no taskbar button and never focused,
// and no desktop notifications: the owner keeps their own screen while a check
// runs (D292). Nothing else of the app changes.
// Run from workspace/, with ANTHROPIC*/CLAUDE* unset:
//   npx electron ../tools/offscreen.mjs --data-dir=<check folder> --remote-debugging-port=9347
//     --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding
import { BrowserWindow, Notification } from "electron";
import "../workspace/main.mjs";

const away = (win) => {
  win.setSkipTaskbar(true);
  win.setPosition(-32000, -32000);
};
const showInactive = BrowserWindow.prototype.showInactive;
BrowserWindow.prototype.show = function show() {
  away(this);
  showInactive.call(this);
  away(this);
};
BrowserWindow.prototype.focus = function focus() {};
BrowserWindow.prototype.moveTop = function moveTop() {};
Notification.prototype.show = function show() {};
