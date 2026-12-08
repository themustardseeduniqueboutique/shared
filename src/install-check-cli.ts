#!/usr/bin/env node
/**
 * `boutique-shared-check` (M-05): the api, the back office and the register run it before every
 * build and test run (npm `pre` scripts), in the app's own folder. Exit 1, with the problem in plain
 * words, when the installed @boutique/shared isn't the commit package.json pins (sharedCheckReport).
 */
import { checkSharedInstall, sharedCheckReport } from './install-check.js';

const report = sharedCheckReport(checkSharedInstall(process.cwd()));
if (report.out) console.log(report.out);
if (report.err) console.error(report.err);
process.exitCode = report.exitCode;
