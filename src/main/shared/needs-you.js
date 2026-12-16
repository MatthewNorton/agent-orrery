// @ts-check
'use strict';

// The attention states that need you, and the words a notification gives each: main's one copy
// (live/ships.js, attention-notifier.js, tray/status.js). The renderer cannot load it and keeps its own in util.js
// (AUR.needsYou, AUR.ATTENTION's labels); test/shared-needs-you.test.js checks that they agree.

/** @import { Attention } from '../../types/contract' */

const NEEDS_YOU_LABELS = Object.freeze({ question: 'Question', permission: 'Needs permission' });

/**
 * The agent is blocked on you: a question to answer or a permission to grant.
 * @param {Attention | null | undefined} attention
 * @returns {attention is 'question' | 'permission'}
 */
const needsYou = (attention) => attention === 'question' || attention === 'permission';

module.exports = { NEEDS_YOU_LABELS, needsYou };
