BLOCH  -  crystal structure viewer and editor           (Mac)

INSTALL
 1. Drag Bloch onto the Applications folder in this window.
 2. Open Bloch from Applications (or Launchpad).

FIRST LAUNCH - macOS will probably say it cannot verify the app
 This build is not yet notarized by Apple. It is safe to allow once:
   System Settings > Privacy & Security > scroll down to the message about
   "Bloch" > press "Open Anyway" > Open.
 Or, in Terminal:
   xattr -dr com.apple.quarantine /Applications/Bloch.app

USING IT
 - File > Open (Cmd+O) opens CIF, POSCAR/CONTCAR, CHGCAR/PARCHG/LOCPOT, cube and xyz files.
   You can also drop files on the window.
 - Help > Bloch User Manual (F1) has the full guide, with a 5-minute walkthrough.
 - Samples... in the top bar loads small example structures.

REQUIREMENTS
 A Mac with Apple Silicon or an Intel processor, macOS 11 or later.

Bloch is free software (MIT licence). Source, updates and bug reports:
  https://github.com/Pravanop/Bloch
If you use it in your work, please cite it (see CITATION.cff on that page).
