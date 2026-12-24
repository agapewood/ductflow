# DuctFlow — Windows instructions (no experience needed)

This guide is written for someone who has **never installed a program this way**.
If you can double-click a file and click "Next", you can do this. There are only
**two one-time steps** and then one file you open whenever you want to use it.

DuctFlow is a program that opens in your **web browser** (Edge, Chrome, Firefox).
It is not a normal "installed" app with a Start-menu icon — it runs from the folder
you downloaded, and you start it with a double-click.

---

## Before you start

You need two things:

1. **The DuctFlow folder** on your computer (the one this file is in).
2. **Node.js** — a free helper program the app needs. If you don't have it, the
   setup file below will tell you and send you to the download page.

You do **not** need to understand Node.js. You install it once, like any other
program, and never think about it again.

> **Antivirus note:** if your antivirus blocks the `.bat` files, open the DuctFlow
> folder, click the address bar at the top of the window, type `cmd` and press
> Enter. Then type `npm install` and press Enter (once), and later `npm run dev`
> to start it. That does exactly the same thing the two files do.

---

## Step 1 — Run setup (do this once)

In the DuctFlow folder, find the file:

> **`DuctFlow - Setup.bat`**

**Double-click it.**

* A black window opens. It checks your computer, then installs the app's
  components. **This can take a minute or two** — that is normal. Wait until it
  says **"Setup complete."**
* If a blue box pops up saying *"Windows protected your PC"*:
  click **More info** → **Run anyway**. This is normal for small programs that
  haven't paid for a Microsoft certificate; it does not mean anything is wrong.
* If it says **Node.js is NOT installed**, it will open the Node.js website for
  you. Click the big green **LTS** button, run the installer, keep clicking
  **Next** until it finishes, then double-click **`DuctFlow - Setup.bat`** again.

When you see **"Setup complete"**, you're done with Step 1 forever. You never need
to run setup again (unless you move the folder or update the app).

Press any key or close the black window.

---

## Step 2 — Start the program (each time you want to use it)

In the DuctFlow folder, find:

> **`DuctFlow - Start.bat`**

**Double-click it.**

* A black window opens with some text, and **your web browser opens DuctFlow**
  after a few seconds.
* If the browser does not open on its own, type this into your browser's address
  bar: **`http://localhost:5173`**

**Leave the black window open while you use DuctFlow.** It is the program running.
If you close it, DuctFlow stops working. When you're finished, just close the
black window.

> **"localhost" is your own computer.** That long address just means "the DuctFlow
> program running on this PC." It does not use the internet and sends nothing
> anywhere.

---

## Using it

* **Pan** with the right mouse button, **zoom** with the scroll wheel, **click** a
  part to select it.
* Add parts from the list on the left. The panel on the right shows each part's
  numbers. The area in the middle shows the duct in 3D.
* A welcome message explains what the program is (and isn't) the first time. If
  you close it, click **About** at the top to read it again.

---

## If something goes wrong

| Problem | What to do |
|---|---|
| Double-clicking does nothing, or the window flashes and closes | Right-click the `.bat` file → **Edit**, or open it once and read the message. Most often it means **Node.js isn't installed** — run setup again. |
| "Windows protected your PC" | Click **More info** → **Run anyway**. |
| Browser says "This site can't be reached" | The black window probably closed. Run **`DuctFlow - Start.bat`** again and wait a few seconds. |
| "Port 5173 is already in use" | DuctFlow is probably already running in another black window. Check your browser's tabs, or close the other black window and start again. |
| Setup says it could not install | You need an internet connection the first time. Check your Wi-Fi, then run setup again. |
| You moved the folder | Just run **`DuctFlow - Setup.bat`** once more in the new location. |

---

## To remove it

Delete the DuctFlow folder. Nothing was installed anywhere else on your computer.
(Node.js, if you installed it, is separate and can be removed from
**Settings → Apps** if you ever want to.)

---

## A note from the author

This is free to use. It is a **concept and feasibility tool** — not a replacement
for commercial engineering software. It will give you a good idea of whether an
airflow design is roughly right before you build it. If it saved you time and you'd
like to help keep it going, there's a coffee link inside the program. No obligation
at all.
