import type { HelpGuide, HelpTopic } from './help.js';
import { GIFT_CARD_UNCHECKED_DAY_CAP_CENTS } from './gift-card-payments.js';
import { formatUsd } from './money.js';

/**
 * The register's help (HELP-01): one topic per screen or panel, opened by the "?" button, and the
 * staff quick-start printed from it (in the register and the back office). Plain words, the screen's
 * own button names, 3 to 5 everyday tasks each. Change it in the same commit as the screen.
 */
export const REGISTER_HELP: HelpTopic[] = [
  {
    id: 'setup',
    title: 'Set up this register',
    purpose: 'Connects this computer to the store, once. After that it opens on the sign-in screen with the products, prices and staff ready.',
    tasks: [
      {
        id: 'sign-in',
        title: 'Set it up by signing in',
        steps: [
          'An admin or manager signs in with their back office email and password (and the 6-digit code from their phone if two-step login is on).',
          'Pick which register this computer is. Only an admin can add a new register.',
          'Wait while it downloads the products, prices and staff: then the sign-in screen shows.',
        ],
      },
      {
        id: 'key',
        title: 'Set it up with a register key',
        steps: [
          'In the back office, go to Registers, add the register (or Replace key) and copy its key.',
          'Here, tap Use a register key instead.',
          'Fill in the server address, paste the key and choose a receipt prefix (R1, R2, R3: one per register), then Connect.',
        ],
      },
      {
        id: 'move',
        title: 'Move a register to a new computer',
        steps: [
          'On the old computer, check the top bar says All sent (every sale sent).',
          'Set up the new computer as that same register.',
          'Stop using the old computer for selling.',
        ],
      },
      {
        id: 'turned-off',
        title: 'It says "This register was turned off"',
        steps: [
          'An admin turned this register off in the back office (for a computer that is lost, sold or no longer used). When it next connected, it deleted everything it kept on this computer: its sales, register days, staff PINs and its key.',
          'Its sales that were already sent are safe in the back office.',
          'To use this computer again, an admin turns the register on (Settings, then Registers) or picks another one, then taps Set up this computer again here.',
        ],
      },
    ],
    manager: ['Setting up needs an admin or a manager. Only admins add a new register.'],
  },
  {
    id: 'login',
    title: 'Sign in',
    purpose: 'Everyone signs in with their own PIN, so sales and hours are recorded under the right name.',
    tasks: [
      {
        id: 'sign-in',
        title: 'Sign in',
        steps: [
          'Tap your name.',
          'Type your PIN on the keypad (or the keyboard) and press Enter. Use your own name and PIN, never someone else\'s.',
          'The register signs you out after each sale (the change to give stays on screen until the next person signs in) and when nobody touches it for a few minutes.',
          'For 2 minutes after your sale it asks "Carry on as …?" with your name picked: type your PIN to carry on, or anyone else taps their own name. It doesn\'t ask managers or admins, or when the register signed you out for idle minutes.',
          'A sale signed out halfway waits on the register: whoever signs in next carries on with it, and the log names you both.',
        ],
      },
      {
        id: 'clock',
        title: 'Clock in or out',
        steps: ['Tap Clock in / out.', 'Tap your name and type your PIN.', 'It records your time only: sign in as usual to sell.'],
      },
      {
        id: 'new-pin',
        title: 'Choose a new PIN',
        steps: [
          'If the register asks you to choose a new PIN after you type yours, type a new one, then type it again. Nobody else should know it.',
          'Cashiers: 4 to 8 digits. Managers and admins: 6 to 8. Obvious ones (1234, 1111, a year or a date) are refused.',
          'A PIN an admin set for you works only after you choose your own, which needs the internet: offline, someone else signs in meanwhile.',
          "A PIN you had before works offline as usual, and the register asks again when it's back online.",
        ],
      },
      {
        id: 'pin-trouble',
        title: 'Wrong or forgotten PIN',
        steps: [
          "After 5 wrong PINs in a row your name is locked for a minute, and managers are told. While it is locked you can't sign in, approve or use the time clock.",
          'Another lock within a day lasts longer: 5 minutes, then 15, then an hour. After your right PIN, the next lock is a minute again.',
          'After 15 wrong PINs at one register in 10 minutes, whoever typed them, that register takes no PINs for 5 minutes.',
          "An admin can lift your lockout early in the back office (To review, then Lift lockout) once they know it was you: it ends within a minute while the register is online. The register's 5 minutes end by themselves.",
          'Forgot it? An admin sets a new PIN in the back office (Staff, then PIN), and you choose your own at your next sign-in.',
        ],
      },
      {
        id: 'missing',
        title: 'Your name is not on the list',
        steps: ['An admin adds you in the back office (Staff) with a register PIN.', 'Then wait a minute: the list on this screen updates by itself.'],
      },
    ],
    where: [
      'Help (F1) explains the screen you are on, on every screen.',
      'Clock in / out is under the names.',
      'When registers sign out (after each sale, and after how many idle minutes) is set for the whole store by an admin in the back office: Settings, then Staff.',
    ],
  },
  {
    id: 'sell',
    title: 'Sell',
    purpose: 'Ring up a sale: add items, change them if needed, take payment and print the receipt.',
    tasks: [
      {
        id: 'add',
        title: 'Add items',
        steps: [
          'Scan the barcode, or type a name or SKU in the box and press Enter.',
          'On a phone or tablet, tap Scan with camera and point the back camera at the barcode: each code it reads is added, with a beep. Tap Close when you are done.',
          'Typing a name: after two letters the items that match show under the box. Tap the right size or color (or press the down arrow, then Enter). Escape clears the box.',
          'Several of the same item: type the number and * first (3* for three), then scan.',
          'No barcode (gift wrap, alterations, bags): tap its quick key, under the box. On a phone, tap Quick keys first.',
          'Tap the quantity to change it.',
          'Tap a line to pick it: Discount, Price and Remove show on the line you picked (to start with, the item you just added). Remove takes the line off.',
        ],
      },
      {
        id: 'discount',
        title: 'Give a discount or change a price',
        steps: [
          'Whole sale: tap Discount (F8) and tap a percent, or type one like 15% or an amount like 5.00.',
          'One item: tap its line, then Discount. Pick why first if you like (Damaged, Price match, Staff, Loyalty, or Other and type it): it shows in the Discounts report.',
          'Wrong price on the tag: tap the line, then Price, and type the new price and the reason.',
          'A manager approves discounts and price changes with their PIN.',
          "A discount you give doesn't add to a promotion on the same item: the item gets whichever saves the customer more.",
        ],
      },
      {
        id: 'pay',
        title: 'Take payment',
        steps: [
          'Cash: type what the customer gave you in the Cash box (blank = the exact amount), then Cash (F2). The change to give shows big when the sale is done.',
          'Card: tap Card (F4). It charges the whole amount due: let the customer follow the card terminal.',
          "Card terminal not working: tap Card (other machine) and a manager says yes. Charge the card on the other card machine (or the terminal on its own); when it's approved there, check the amount, add the card's brand and last 4 digits if you can see them, and tap Charged.",
          'Gift card or store credit: tap that button under Cash and Card.',
          'Points: tap Points under Cash and Card and choose how much. They come off the price before tax, so the total drops; Remove takes them off again.',
          'Paying two ways: take part one way, then the rest the other way. Part on a card: tap Split card… (Shift+F4) and type that part. Part in cash: type it in the Cash box, then Cash (F2).',
        ],
      },
      {
        id: 'finish',
        title: 'Finish and print',
        steps: [
          'When nothing is left to pay, the sale finishes and the receipt prints. Done shows the change to give at the top.',
          'If the store records who sold each sale, Sold by shows above the payment buttons: tap it before paying to credit another staff member (it starts as you).',
          'Gift receipt prints one without prices.',
          "Email it sends the receipt too: the customer's email is filled in when they have one. Check it, then tap Send receipt.",
          'Tap Next customer to start the next sale.',
        ],
      },
      {
        id: 'hold',
        title: 'Hold a sale for later',
        steps: ['Tap Hold (F9) and type a name to find it by. The button says how many sales are waiting.', 'To bring it back: More…, then Held sales, and pick it.'],
      },
    ],
    where: [
      'On a wide screen the sale is on the right (the customer, the lines, the total and the payments) and finding items is on the left (the scan box, the items that match, the quick keys and the tools).',
      'Shortcut keys are on the buttons: F1 help, F2 cash, F3 return items, F4 card, F6 customer, F7 price check, F8 discount, F9 hold, F10 gift card. Split card… is Shift+F4.',
      'More… has everything else: held sales, notes, Clear sale, the drawer, custom items, tax-exempt sales, reprints, price check, gift cards, layaways, cash in / out, Day so far and closing the day.',
      'The top bar says All sent when every sale has been sent, or "N refused: tell a manager" in red while the server has refused a sale. Selling works without internet: sales send by themselves when it is back. Tap Offline in the top bar to see what still works and what needs the server.',
    ],
    manager: ['Discounts and price changes.', 'Opening the drawer without a sale.', 'Custom items over the store limit.', 'Tax-exempt sales on an expired certificate, a certificate typed in for one sale (a disabled veteran\'s card only if your store asks for it), or one that differs from the one on file.'],
    related: ['returns', 'customers', 'gift-cards', 'layaways', 'more', 'training'],
  },
  {
    id: 'returns',
    title: 'Returns and exchanges',
    purpose: 'Take items back on the Sell screen. The money goes back the way it was paid, and an exchange is a return and a sale on one receipt.',
    tasks: [
      {
        id: 'with-receipt',
        title: 'Return with a receipt',
        steps: [
          'Tap Return items (F3).',
          'Scan the receipt barcode or type its number (or pick it from Recent receipts on this register). Old receipts from Erply are found the same way.',
          "On a phone or tablet, tap Scan with camera and point the back camera at the receipt's barcode.",
          'Tap + next to each item coming back and choose why it is coming back.',
          "Final sale, No returns or Bought on layaway on a line: the store's policy doesn't take it back. With manager only beside it, the register asks a manager once for everything on the return. If not, it can't come back at a register. Is it broken or bad? Choose Defective or damaged as the reason first: a manager can then decide.",
          "Something marked No returns, food for one, or that comes back as Defective or damaged starts as Damaged, so it doesn't go back on sale. Change it if it can.",
          'Tap Add to sale.',
          "The points the items earned come off the customer's points, on old Erply receipts too; the receipt shows them as Points taken back.",
        ],
      },
      {
        id: 'find-sale',
        title: 'Find a sale without the receipt',
        steps: [
          'Tap Return items (F3), then Find a sale.',
          "Type what you know: the card's last 4 digits (and its brand), the customer's name or phone, the dates, the amount or part of the receipt number. One is enough.",
          "Tap Search. Sales from every register and from Erply's history show, newest first, with the time, register, customer, cards and items.",
          'Tap the right sale: it opens like a scanned receipt. A sale found this way is proof of purchase. Nothing matches? Use No receipt (manager), if your register has it.',
        ],
      },
      {
        id: 'refund',
        title: 'Give the money back',
        steps: [
          'With only returns on the sale, the screen shows Refund due.',
          'Tap the refund button shown, for example Refund to the card it was paid with, or Refund cash.',
          'Paid on the other card machine: tap Refund on the other card machine (a manager says yes), refund it on that machine, then tap Refunded. Or give it back as cash or store credit.',
          "Store credit or a gift card for items that weren't paid that way (an old Erply receipt, cash, a card) needs a manager's approval on their phone, so the internet must be on.",
          'The receipt prints with the reason.',
        ],
      },
      {
        id: 'exchange',
        title: 'Exchange',
        steps: [
          'Add the items coming back as above, then scan the new items on the same sale.',
          'If the new items cost more, take payment for the difference. If they cost less, refund it.',
          'Same value: tap Even exchange: finish.',
        ],
      },
      {
        id: 'no-receipt',
        title: 'No receipt',
        steps: [
          "If the store doesn't take returns without proof of purchase, there is no No receipt button. Look the sale up with Find a sale: by phone number, name, email or card. A gift receipt or an order confirmation is proof too.",
          'They have the receipt, but the internet is down? Type its number, tap Find, then They have the receipt: pick the item by hand. A manager decides.',
          'Otherwise tap Return items, then No receipt (manager).',
          'Scan or search the item (on a phone or tablet, Scan with camera reads its barcode) and choose why it is coming back.',
          'The refund starts at what the item sells for today, with any sale on it; change it if the manager says so.',
          'Tap Add to sale: a manager approves that amount on their phone (offline, with their PIN here). If more comes back later, or the sale waits over an hour, they approve again.',
          'The money goes back as cash, store credit or a gift card (never to a card).',
          'Store credit or a gift card needs the internet: a manager approves it on their phone. Offline, refund it in cash.',
        ],
      },
    ],
    manager: [
      'Returns without a receipt, if the store takes them.',
      'Final sale items (one on clearance counts, while its price runs), food and anything else marked No returns, and items bought on a layaway. If the store set its registers to refuse these, only one that is defective or damaged can come back here.',
      'A gift card bought today, to put a mistake right.',
      'Purchases older than the return window.',
      'Giving money back a different way than it was paid (Refund another way).',
    ],
    related: ['sell', 'receipts'],
  },
  {
    id: 'gift-cards',
    title: 'Gift cards',
    purpose: 'Sell, reload and check gift cards, and take them as payment. The money on a card belongs to the customer until it is spent.',
    tasks: [
      {
        id: 'sell',
        title: 'Sell or reload a card',
        steps: [
          'Tap More…, then Gift card (F10), then Sell or reload.',
          'Scan the card (or type its number; on a phone or tablet, tap Scan with camera), then tap an amount or type one.',
          'Tap Add … to the sale: the card goes on the sale. Take payment as usual.',
          `Paid by card, on the other card machine or by check: past ${formatUsd(GIFT_CARD_UNCHECKED_DAY_CAP_CENTS)} of gift cards a day at this register, a manager approves the sale on their phone. Offline, the card works once a manager approves the sale in the back office.`,
          'A gift card slip with the balance prints with the receipt.',
        ],
      },
      { id: 'balance', title: 'Check a balance', steps: ['More…, then Gift card, then Balance.', 'Scan the card and tap Check balance. Print balance slip if the customer wants it on paper.'] },
      { id: 'pay', title: 'Pay with a gift card', steps: ['At payment, tap Gift card.', 'Scan the card: it pays up to what the sale owes, and the receipt shows what is left on it.'] },
      {
        id: 'replace',
        title: 'Replace a card or reprint its slip',
        steps: [
          'Move to a new card (manager): scan the old card and the new one. The whole balance moves and the old card is closed.',
          'Reprint slip: type the receipt number of the sale.',
        ],
      },
    ],
    where: ['Slips print only the last 4 digits of the card number.'],
    manager: ['Printing the whole card number.', 'Moving a balance to a new card.', 'Checking more cards after several wrong numbers.'],
    related: ['sell'],
  },
  {
    id: 'layaways',
    title: 'Layaways and special orders',
    purpose: 'Hold items for a customer with a deposit (layaway), or order something in (special order), then take payments until they pick up.',
    tasks: [
      {
        id: 'layaway',
        title: 'Start a layaway',
        steps: [
          "Ring up the items and add the customer: a layaway needs their customer record (if they aren't found, tap New customer).",
          'Tap Layaway, under Cash and Card (or More…, then Layaway / Orders, then Put this sale on layaway).',
          'Check the Pay by date (a note is optional) and tap Create layaway.',
          'The items keep the prices the sale shows, sale prices too, even if the sale ends before they are picked up. A single-use coupon stays on sales: take it off first. Points and a tax exemption on the sale are not used on the order. At the pick-up, points can pay what is still owed, and the exemption goes on the sale before you tap Pick up.',
          'Tap or type the deposit and tap Take deposit (or No deposit now), then take the payment.',
          'A smaller first deposit than the screen says, none at all, or a later Pay by date needs a manager: the register asks.',
          'The order slip prints with what is still owed.',
          "Layaways and special orders need the internet (Erply's offline mode can't do them either): with no internet, write it down and enter it when the internet is back.",
          "Training mode can't start a layaway, as it would be a real one: start your first real one with a manager beside you.",
        ],
      },
      {
        id: 'special',
        title: 'Start a special order',
        steps: [
          'More…, then Layaway / Orders, then New special order.',
          'Describe each item (brand, style, size, color) and its price.',
          'Tap Create special order, then take the deposit.',
        ],
      },
      {
        id: 'pay-pickup',
        title: 'Take a payment or hand the order over',
        steps: [
          'More…, then Layaway / Orders, and find the order (name, phone, email or order number).',
          'Take a payment puts a payment on the sale.',
          'Pick up when the customer collects: what they already paid counts toward the total.',
          'With more than one item on it, choose what goes now. The rest stays on the order, with what is left of what they paid, and the slip lists it.',
          'If they no longer want the rest, tap End the order with these items. What was paid for the rest then goes back from the order, and a manager approves it on their phone.',
          'A layaway goes home once it is paid in full.',
          "Past a layaway's Pay by date, a manager decides before a payment goes on, or a pick-up with something left to pay. One that is paid in full is picked up as usual.",
          'Mark arrived when a special order comes in.',
        ],
      },
      {
        id: 'cancel',
        title: 'Cancel an order (manager)',
        steps: [
          'Open the order and tap Cancel order (manager).',
          'A layaway, one past its Pay by date too: the store keeps everything paid, and nothing goes back. The items go back on sale.',
          'To make an exception for a layaway, tick Give some of it back, then enter how much, why, and how it goes back.',
          'A special order: enter any cancellation fee. The rest of the deposit goes back as cash, a gift card or store credit.',
          'When deposit money goes back, a manager approves it on their phone, so the internet must be on. One approval covers the cancel and giving the money back.',
        ],
      },
    ],
    manager: ['Cancelling an order and giving back the deposit.', 'A payment on a layaway past its Pay by date, or its pick-up with something left to pay, and a layaway with a smaller first deposit or longer to pay than usual.'],
    related: ['sell', 'customers'],
  },
  {
    id: 'customers',
    title: 'Customers on a sale',
    purpose: 'Add the customer to a sale so they earn points, can use store credit, and their purchases are kept together.',
    tasks: [
      {
        id: 'attach',
        title: 'Add a customer to the sale',
        steps: [
          'Tap + Customer (F6).',
          'Search by name, phone or email, and tap the customer: they go on the sale and their details open.',
          "On a phone or tablet, Scan with camera reads the barcode on a customer's card into the search.",
          'Tap Done. The sale shows their name, points and store credit on one line.',
          "Offline, the search finds no one: type the customer's phone number (all 10 digits) or scan their loyalty card, then tap Use … for this sale. The server finds them when the sale is sent, and they get its points.",
        ],
      },
      {
        id: 'new',
        title: 'Add a new customer',
        steps: [
          'In the customer search, tap New customer.',
          'Type the name and a phone or email.',
          "Offers by email: tick if they want the store's news by email. Offers by text: tick only if they agreed in writing.",
          'If it says Already a customer?, use that record instead of making a second one.',
        ],
      },
      {
        id: 'credit',
        title: 'Use points or store credit',
        steps: [
          'With the customer on the sale, tap Points or Store credit at payment.',
          'Points take money off the items before tax (a points discount); store credit pays like cash.',
          'Items bought with points give their points back when they are returned.',
          'The receipt shows the points used, the points earned and the balance.',
        ],
      },
      { id: 'change', title: 'Change or remove the customer', steps: ["Tap the customer's line on the sale: their details open, with their purchases and notes.", 'Remove from sale takes them off the sale; Change customer picks someone else.'] },
    ],
    manager: ['Merging two records of the same person (Merge duplicate…).'],
    related: ['sell'],
  },
  {
    id: 'more',
    title: 'The More… menu',
    purpose: 'Everything that is not needed on every sale.',
    tasks: [
      {
        id: 'custom',
        title: 'Custom item (alterations, gift wrap)',
        steps: ['More…, then Custom item.', 'Pick the item, type the price and what it is for.', 'Over the store limit, a manager approves.'],
      },
      {
        id: 'tax-exempt',
        title: 'Tax-exempt sale',
        steps: [
          'Add the customer: their certificate on file makes the sale tax exempt by itself while it is valid. Charge tax on this sale takes it off.',
          'An expired certificate charges tax: tap Manager: exempt this sale anyway, and a manager approves it.',
          "A buyer whose certificate isn't on a customer record: More…, then Tax-exempt sale. Choose the exemption, look at the paper or card it names, then type the certificate number, the issuing state, and the buyer's name and address. A manager approves it. A disabled veteran's card needs no manager, unless your store asks for one.",
          'The receipt names the buyer. A store copy prints too, for the buyer to sign (not for a disabled veteran): keep it with a copy of the certificate.',
          'If the back office changed or removed the certificate meanwhile, a manager approves the exemption when the sale is paid.',
        ],
      },
      { id: 'price-check', title: 'Price check and stock (F7)', steps: ['Scan or type the item: you see its price, how many you can sell now (Can sell) and how many are on order.', 'Items on a layaway, or held for a special order that has arrived, are in the store but not for sale. The lookup says so under the number, for example 3 in stock, 1 on layaway.', 'Add to sale puts it on the current sale.'] },
      {
        id: 'note-drawer',
        title: 'Notes, clearing a sale, the drawer and reprints',
        steps: [
          'Note: a note on this sale. Tick Print on receipt to print it; otherwise only staff see it (Receipts, back office).',
          'Open drawer (manager): opens the cash drawer without a sale (counted as a no-sale).',
          'Clear sale: takes everything off the sale (items and returns) and starts again. It asks first.',
          'Reprint last receipt, or Gift receipt (last sale).',
        ],
      },
      {
        id: 'promotions',
        title: 'Promotions and coupons',
        steps: [
          'Store promotions apply by themselves.',
          'For a coupon: More…, then Promotions, and type or scan the code.',
          'A promotion never adds to a discount you give: on each item (or on all the items of a "buy 2, get 1" or "spend $100" deal) the register keeps whichever saves the customer more.',
          'A deal\'s saving is spread over its items, so returning one gives back what was paid for it.',
          'A single-use coupon (a code like ABCD-EFGH, printed or emailed): scan or type it in the scan box. The register checks it with the server, so it needs the internet; each code works once.',
          'Returning a sale that used a single-use coupon does not give the code back. A manager can issue a new one in the back office (Promotions).',
          'If the store prints a code for the next visit on receipts, it prints on the first receipt only when the register is online, never on reprints or gift receipts.',
        ],
      },
    ],
    where: ['Lock register signs you out and keeps the sale open: whoever signs in next carries on with it.', 'Back office opens the back office in the browser.'],
    manager: ['Open drawer.', 'Quick add product (a new product made at the register).'],
    related: ['sell', 'day', 'gift-cards', 'layaways', 'pickups'],
  },
  {
    id: 'pickups',
    title: 'Orders and paid items picked up in store',
    purpose: 'Website orders for pick-up, and sales paid here whose items wait for the customer: find it, check who collects it, and mark it picked up.',
    tasks: [
      { id: 'find', title: 'Find the order', steps: ['Tap More…, then Pick-ups.', 'Waiting shows orders not collected yet. Search by order number, name or phone.'] },
      {
        id: 'hand-over',
        title: 'Hand it over',
        steps: [
          "Open the order and check the customer's ID, then tick ID checked.",
          'Add a note if someone else collects it (who it was).',
          'Tap Picked up. Print the slip again if they want a copy.',
        ],
      },
      {
        id: 'keep',
        title: 'Keep a paid sale here until the customer comes back',
        steps: [
          'After the sale, on Done, tap Keep it here for pick-up.',
          "Type who comes for it (the customer's name is there already) and where you put it.",
          'Two claim slips print: one for the customer, one to put with the items. It is listed under Pick-ups, on every register.',
        ],
      },
      {
        id: 'refunded',
        title: 'Refunded orders',
        steps: ["Refunded in full: don't hand it over.", 'Partly refunded: hand over only the items not marked refunded.'],
      },
    ],
    related: ['more'],
  },
  {
    id: 'receipts',
    title: 'Receipts',
    purpose: "This register's recent receipts: reprint them, print a gift receipt, or email them.",
    tasks: [
      { id: 'reprint', title: 'Reprint or email a receipt', steps: ['Open the Receipts tab.', 'Find the sale (newest first) and tap Reprint, Gift receipt or Email.'] },
      {
        id: 'sent',
        title: 'Check that sales were sent',
        steps: [
          'Each sale shows Sent once the back office has it. Waiting sales send by themselves when the internet is back.',
          'Tap Send now to send them right away.',
          'A refused sale shows in red: tell a manager (they fix it in the back office, Needs attention).',
          'Once a manager has resolved it there, it shows Resolved by a manager with their note, within a minute. The server never had that sale, so it can\'t be voided here.',
        ],
      },
      { id: 'return', title: 'Take something back from a receipt', steps: ['Go to Sell, tap Return items (F3) and type the receipt number.'] },
    ],
    related: ['returns'],
  },
  {
    id: 'day',
    title: 'Day (cash office)',
    purpose: 'Open the day with the cash in the drawer, record cash put in or taken out, and close the day with a count (the day closing).',
    tasks: [
      {
        id: 'open',
        title: 'Open the day',
        steps: ['Count the cash in the drawer: type the total, or count bills and coins.', 'Tap Open the day with $… and start selling.'],
      },
      {
        id: 'cash-in-out',
        title: 'Cash in, cash out, drop to safe (manager)',
        steps: [
          'More…, then Cash in / out (or on the Day tab).',
          'Choose Cash in, Cash out or Drop to safe, type the amount and the reason.',
          'Tap Save and open the drawer. A slip prints: keep the receipt for anything paid out.',
        ],
      },
      { id: 'x-report', title: 'Check the day so far (manager)', steps: ['More…, then Day so far.', 'It shows the sales and the expected cash so far. The day stays open.'] },
      {
        id: 'close',
        title: 'Close the day (manager)',
        steps: [
          'Finish or hold any sale still open.',
          'More…, then Close the day, and count all the cash in the drawer (bills and coins).',
          'See what was expected, then type what stays in the drawer for tomorrow: the rest is the bank deposit.',
          'The day closing prints (Erply calls it the X-report). Put it in the bank bag with the deposit.',
          'Card (other machine) payments are listed on the day closing: tick each one off on that machine\'s end-of-day batch report.',
        ],
      },
    ],
    manager: ['Cash in / out, Day so far and closing the day.'],
    related: ['sell'],
  },
  {
    id: 'training',
    title: 'Training mode',
    purpose: 'Practise on the real register without anything counting: sales, returns, exchanges, holds and a practice day.',
    tasks: [
      {
        id: 'start',
        title: 'Start training (manager)',
        steps: [
          'Settings, then Training mode, then Start training mode… and confirm.',
          'Everyone is signed out, and a striped TRAINING MODE bar shows on every screen, the PIN screen too.',
          "Held sales and today's day wait, untouched, until training ends.",
        ],
      },
      {
        id: 'practise',
        title: 'Practise',
        steps: [
          'Sign in as usual and ring practice sales, returns, exchanges and holds, or open and close a practice day.',
          'Practice receipts are numbered TRAIN-000001 and so on, print TRAINING - NOT A RECEIPT, and never go to the back office.',
        ],
      },
      {
        id: 'different',
        title: 'What is different in training',
        steps: [
          'Cards go to the practice card terminal, which charges nobody and approves every card. To practise a declined card: More…, then Practise a declined card. To practise a card payment not confirmed: More…, then Practise a card payment not confirmed.',
          'The cash drawer never opens.',
          'Customers, products, layaways, gift card moves, emailed receipts and register setup are turned off.',
          'Clock in / out still records your real hours.',
        ],
      },
      {
        id: 'end',
        title: 'End training (manager)',
        steps: [
          'Tap Leave training… in the bar, on any screen, and enter a manager PIN.',
          'Practice sales, receipts and the practice day are thrown away, and everyone signs in again. The back office Activity page shows who practised.',
        ],
      },
    ],
    manager: ['Starting and ending training mode.'],
    related: ['sell', 'settings'],
  },
  {
    id: 'customer-display',
    title: 'Customer display',
    purpose:
      'A second screen facing the customer shows the sale as you ring it up, what they saved, what they paid and their change. It stays off until a manager turns it on.',
    tasks: [
      {
        id: 'turn-on',
        title: 'Turn it on (manager)',
        steps: ['Settings, then Customer display: choose On and tap Save.', 'To stop using it, choose Off and Save.'],
      },
      {
        id: 'web',
        title: "Put it on the customer's screen (web register)",
        steps: [
          'Tap Customer screen at the top (or Open the customer display in Settings): a new window opens.',
          'Drag that window to the monitor facing the customer and press F11 there to fill the screen.',
          'Closed by mistake? Customer screen opens it again, showing the sale in progress.',
        ],
      },
      {
        id: 'windows',
        title: 'In the Windows app',
        steps: [
          'It opens by itself, full screen, on the second monitor whenever one is plugged in.',
          'Unplug that monitor or turn the setting off and it closes.',
        ],
      },
      {
        id: 'shows',
        title: 'What the customer sees',
        steps: [
          'Each item with its price and any discount, the tax and total, "You saved", what was paid and the change.',
          "Never staff names, notes, discount reasons, card numbers or the customer's points or store credit: just their first name.",
        ],
      },
      {
        id: 'between',
        title: 'Between customers, and in training',
        steps: ['"Thank you" and the store name, with the logo from the receipt design.', 'In training mode it shows the TRAINING stripe too.'],
      },
    ],
    manager: ['Turning the customer display on or off (Settings).'],
    related: ['settings', 'sell'],
  },
  {
    id: 'settings',
    title: 'Settings (managers)',
    purpose: "This register's printer, cash drawer and card terminal, a few store rules, and whether its saved data is encrypted.",
    tasks: [
      {
        id: 'printer',
        title: 'Printer and cash drawer',
        steps: [
          'Choose where receipts print and the characters per line (42 for 80 mm paper, 32 for 58 mm).',
          'Choose when the drawer opens, and the drawer pin.',
          'Save, then Print test receipt and try both drawer tests: keep the pin that opens the drawer.',
        ],
      },
      {
        id: 'terminal',
        title: 'Card terminal',
        steps: [
          'Through the Register Helper on this computer takes real cards.',
          'Practice card terminal (cards are not charged) approves every card and charges nobody. Choose it on the test site only: at the real store, a sale paid on it goes to Needs attention. On the test site, an admin first ticks Book sales paid on the practice card terminal in the back office (Registers), or these sales go to Needs attention there too. Training mode uses it on its own.',
        ],
      },
      {
        id: 'receipt',
        title: 'Receipt header and footer',
        steps: [
          'Store name, address and footer printed on receipts from this register, and the layaway policy, printed on layaway slips only.',
          'When an admin fills in Store details in the back office, those name, address and phone are used instead.',
        ],
      },
      {
        // Named and worded as the screen's part is ("Register"), so the words in Help are the words on screen (U-04).
        id: 'rules',
        title: 'Register',
        steps: [
          'Signing out after each sale and after idle minutes is set for the whole store by an admin in the back office (Settings, then Staff): this register shows it and follows it.',
          'Return window in days: older purchases come back only with a manager. When it is set for the whole store in the back office (Store details), the register shows it and follows it.',
          'Custom (open-price) items over this many dollars need a manager.',
        ],
      },
      {
        // E-16: the Windows app's "Saved data on this computer" card.
        id: 'saved-data',
        title: 'Saved data on this computer',
        steps: [
          "Says whether the sales and settings this register keeps on this computer are encrypted, so a copied drive or file can't be read. Windows keeps the key for the Windows user.",
          "Not encrypted: turn on BitLocker for this computer's drive.",
          "Before anyone resets this computer's Windows password or reinstalls Windows, check that the top bar says All sent: sales still waiting can't be opened afterwards.",
        ],
      },
    ],
    manager: ['Only managers and admins see Settings.'],
    related: ['training', 'customer-display'],
  },
];

/** "Your first day at the register": the staff quick-start, printed from the register help and the back office. */
export const STAFF_QUICK_START: HelpGuide = {
  id: 'staff',
  title: 'Your first day at the register',
  intro:
    "The everyday steps, in the order you need them. Before the store switches to the new register, everyone practises them in training mode (a manager starts it in Settings). Training mode can't start a layaway, mark an order arrived or email a receipt, as they would change real records: do those with a manager beside you the first time. On the register, Help (F1) explains the screen you are on.",
  sections: [
    { heading: 'Sign in', topic: 'login', tasks: ['sign-in', 'clock'] },
    { heading: 'Open the day', topic: 'day', tasks: ['open'] },
    { heading: 'Sell', topic: 'sell', tasks: ['add', 'pay', 'finish'] },
    { heading: 'Discounts', topic: 'sell', tasks: ['discount'] },
    { heading: "The customer's screen", topic: 'customer-display', tasks: ['shows'] },
    { heading: 'Gift cards', topic: 'gift-cards', tasks: ['sell', 'pay'] },
    { heading: "Layaways (training mode can't start one)", topic: 'layaways', tasks: ['layaway', 'pay-pickup'] },
    { heading: 'Returns and exchanges', topic: 'returns', tasks: ['with-receipt', 'refund', 'exchange'] },
    { heading: 'Close the day', topic: 'day', tasks: ['close'] },
  ],
  footer: 'Stuck? Ask a manager. Anything marked (manager) needs their approval.',
};
