package handler

import (
	"net/http"
	"strings"
)

// The Scam Awareness Centre (/scams), from Rob's brief of 15 December 2026:
// a short check for someone worried they're being scammed (/scams/check) and
// the Scam Smart training (/scams/training). All three pages are public (Rob:
// available without registration) and run in the browser (scamcheck.js,
// scamtrain.js). Nobody's answers are sent or stored; only starts and
// finishes are counted (/stats/play).
//
// The check is rules-based (assess in scamcheck.js):
//
//   - each answer may carry a warning sign (scamSigns);
//   - any strong sign, or three signs of any kind, is red; one or two other
//     signs is amber; none is green;
//   - a request for money (Tag "money") that came out of the blue (Tag
//     "cold") is a sign of its own, "coldmoney";
//   - having already paid or shared something (Tag "affected") never changes
//     the colour: it adds the steps for what was shared (scamShared) above
//     the result, whatever the colour.
//
// Green must never read as "this is safe": its wording is Rob's and says so.
//
// All of the wording, the rules and the list of services are drafts for Rob
// and Consortium's compliance check before the pages are promoted. The
// examples name no real person, company or product, and nothing here may
// read as a view on any investment.

// scamService is somewhere official to get help or check something.
type scamService struct {
	Key   string `json:"key"`
	Name  string `json:"name"`
	What  string `json:"what"`
	URL   string `json:"url,omitempty"`
	Phone string `json:"phone,omitempty"`
	Hours string `json:"hours,omitempty"`
}

// Tel is the phone number for a tel: link.
func (s scamService) Tel() string { return strings.ReplaceAll(s.Phone, " ", "") }

// scamServices are listed on every page. The addresses were checked on 15
// December 2026; check them again whenever the wording changes.
var scamServices = []scamService{
	{Key: "bank", Name: "Your bank",
		What: "If money, card details or banking details are involved, call your bank straight away and ask for its fraud team. Use the number on the back of your card or in your banking app, never a number someone gave you."},
	{Key: "scamwatch", Name: "Scamwatch", URL: "https://www.scamwatch.gov.au/report-a-scam",
		What: "Report a scam to the National Anti-Scam Centre. Reports help warn other people."},
	{Key: "reportcyber", Name: "ReportCyber", URL: "https://www.cyber.gov.au/submit-a-report",
		What: "Report a cybercrime to the police online, for example if you've lost money or someone has got into your accounts or devices."},
	{Key: "idcare", Name: "IDCARE", URL: "https://www.idcare.org/", Phone: "1800 595 160", Hours: "Monday to Friday, 7am to 7pm AEST",
		What: "A free national service that helps people whose personal or identity information has been stolen or misused."},
	{Key: "scammed", Name: "Moneysmart: what to do if you've been scammed", URL: "https://moneysmart.gov.au/check-and-report-scams/what-to-do-if-youve-been-scammed",
		What: "The Australian Government's step-by-step guide."},
	{Key: "alert", Name: "Moneysmart: investor alert list", URL: "https://moneysmart.gov.au/check-and-report-scams/investor-alert-list",
		What: "Names ASIC has found offering investments without a licence or pretending to be someone else. A name that isn't on the list isn't proof it's genuine."},
	{Key: "advisers", Name: "Moneysmart: financial advisers register", URL: "https://moneysmart.gov.au/financial-advice/financial-advisers-register",
		What: "Check that a person offering financial advice is registered, then contact them through the details on the register."},
}

// scamLimits says what these pages can't do (Rob's brief, part 10).
var scamLimits = []string{
	"This check can't tell you whether something is a scam. It points out warning signs and suggests what to do next.",
	"The Investor Project can't investigate a scam or recover lost money. The services listed here can help with that.",
	"We will never ask you for a password, a security code, an account number or an identity document.",
}

// scamSign is a warning sign an answer can carry.
type scamSign struct {
	Key    string `json:"key"`
	Text   string `json:"text"`
	Strong bool   `json:"strong,omitempty"` // one of these alone is red
}

var scamSigns = []scamSign{
	{Key: "codes", Strong: true, Text: "They asked for a password or security code. A genuine bank, government agency or business never asks you to share these."},
	{Key: "access", Strong: true, Text: "They asked you to install software or let them into your device. That can give a stranger control of your banking."},
	{Key: "secret", Strong: true, Text: "They asked you to keep it secret, or discouraged you from talking to family or friends."},
	{Key: "payto", Strong: true, Text: "They asked you to send money to an unfamiliar account, a cryptocurrency wallet or a payment service."},
	{Key: "returns", Strong: true, Text: "They promised unusually high returns, or an opportunity that seems too good to be true."},
	{Key: "pressure", Text: "They are pressuring you to act quickly."},
	{Key: "unverified", Text: "You haven't yet checked for yourself who you are dealing with."},
	{Key: "invoice", Text: "You were asked to pay an invoice you weren't expecting."},
	{Key: "coldmoney", Text: "A request for money came from someone who contacted you out of the blue."},
	{Key: "unsure", Text: "You weren't sure about at least one of the questions. It's worth finding out before you go any further."},
}

// scamOpt is one answer. Tag is "cold" (they made contact out of the blue),
// "money" (they want money) or "affected" (something has already been paid
// or shared, which opens the scamShared step).
type scamOpt struct {
	Text string `json:"t"`
	Sign string `json:"sign,omitempty"`
	Tag  string `json:"tag,omitempty"`
}

// scamQuestion is one step of the check. The questions are Rob's.
type scamQuestion struct {
	ID   string    `json:"id"`
	Q    string    `json:"q"`
	Help string    `json:"help,omitempty"`
	Opts []scamOpt `json:"o"`
}

var scamQuestions = []scamQuestion{
	{ID: "s1", Q: "How did the person or organisation contact you?", Opts: []scamOpt{
		{Text: "Telephone call", Tag: "cold"},
		{Text: "Text message", Tag: "cold"},
		{Text: "Email", Tag: "cold"},
		{Text: "Social media", Tag: "cold"},
		{Text: "Dating website or app", Tag: "cold"},
		{Text: "Investment advertisement", Tag: "cold"},
		{Text: "Someone I already know"},
		{Text: "Other"},
	}},
	{ID: "s2", Q: "What are they asking you to do?", Help: "If they've asked for more than one thing, choose the one that worries you most.", Opts: []scamOpt{
		{Text: "Transfer or invest money", Tag: "money"},
		{Text: "Provide personal information"},
		{Text: "Share passwords or security codes", Sign: "codes"},
		{Text: "Download software or provide access to my device", Sign: "access"},
		{Text: "Pay an unexpected invoice", Sign: "invoice", Tag: "money"},
		{Text: "Help someone financially", Tag: "money"},
		{Text: "Something else"},
	}},
	{ID: "s3", Q: "Are they pressuring you to act quickly?", Opts: []scamOpt{
		{Text: "Yes", Sign: "pressure"},
		{Text: "No"},
		{Text: "Unsure", Sign: "unsure"},
	}},
	{ID: "s4", Q: "Are they promising unusually high investment returns or an opportunity that seems too good to be true?", Opts: []scamOpt{
		{Text: "Yes", Sign: "returns"},
		{Text: "No"},
		{Text: "Unsure", Sign: "unsure"},
		{Text: "Not applicable"},
	}},
	{ID: "s5", Q: "Have they asked you to keep the arrangement secret or discouraged you from discussing it with family or friends?", Opts: []scamOpt{
		{Text: "Yes", Sign: "secret"},
		{Text: "No"},
		{Text: "Unsure", Sign: "unsure"},
	}},
	{ID: "s6", Q: "Have you independently verified who you are dealing with?", Help: "Independently means you found their phone number or website yourself and contacted them that way, not through a number or link they gave you.", Opts: []scamOpt{
		{Text: "Yes"},
		{Text: "No", Sign: "unverified"},
		{Text: "Unsure", Sign: "unverified"},
	}},
	{ID: "s7", Q: "Have they asked you to transfer money to an unfamiliar account, cryptocurrency wallet or payment service?", Opts: []scamOpt{
		{Text: "Yes", Sign: "payto"},
		{Text: "No"},
		{Text: "Unsure", Sign: "unsure"},
	}},
	{ID: "s8", Q: "Have you already transferred money, provided personal information or allowed access to your device?", Opts: []scamOpt{
		{Text: "Yes", Tag: "affected"},
		{Text: "No"},
	}},
}

// scamAction is one protective step. The first eight are Rob's (part 6 of
// his brief), in his order.
type scamAction struct {
	Key     string `json:"key"`
	Text    string `json:"text"`
	Service string `json:"service,omitempty"` // the scamServices entry that helps with it
}

var scamActions = []scamAction{
	{Key: "stop", Text: "Stop communicating with the suspected scammer."},
	{Key: "nomoney", Text: "Do not transfer additional money."},
	{Key: "bank", Service: "bank", Text: "Contact your bank immediately if money or banking information is involved."},
	{Key: "passwords", Text: "Change compromised passwords using a trusted device."},
	{Key: "idcare", Service: "idcare", Text: "Seek assistance from IDCARE if identity information has been compromised."},
	{Key: "scamwatch", Service: "scamwatch", Text: "Report suspicious activity to Scamwatch."},
	{Key: "reportcyber", Service: "reportcyber", Text: "Report cybercrime through ReportCyber."},
	{Key: "talk", Text: "Speak with someone you trust before taking further action."},
	{Key: "device", Text: "Disconnect that device from the internet and don't use it for banking until someone you trust has removed the software and checked it."},
}

// scamSharedItem is something already paid or shared (the step after "Yes"
// to the last question), with the steps it calls for.
type scamSharedItem struct {
	Key     string   `json:"key"`
	Text    string   `json:"t"`
	Actions []string `json:"actions"`
}

var scamShared = []scamSharedItem{
	{Key: "money", Text: "I sent money", Actions: []string{"bank", "nomoney", "reportcyber"}},
	{Key: "card", Text: "I gave bank or card details", Actions: []string{"bank"}},
	{Key: "codes", Text: "I shared a password or security code", Actions: []string{"bank", "passwords"}},
	{Key: "access", Text: "I let them into my phone or computer, or installed something", Actions: []string{"device", "bank", "passwords"}},
	{Key: "id", Text: "I sent identity documents, such as a licence or passport", Actions: []string{"idcare"}},
	{Key: "personal", Text: "I gave other personal details, such as my address or date of birth", Actions: []string{"idcare"}},
}

// scamSharedDefault are the steps when "Yes" was answered and nothing was
// ticked.
var scamSharedDefault = []string{"bank", "talk"}

// scamLevel is one of the three results. Text is Rob's, word for word.
type scamLevel struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Title   string   `json:"title"`
	Text    string   `json:"text"`
	Actions []string `json:"actions"`
}

var scamLevels = []scamLevel{
	{Key: "red", Label: "Red", Title: "Serious warning signs identified",
		Text:    "Your answers have identified serious warning signs. We strongly recommend that you stop communicating with the person and do not transfer any further money until you have independently verified the situation.",
		Actions: []string{"stop", "nomoney", "bank", "passwords", "idcare", "scamwatch", "reportcyber", "talk"}},
	{Key: "amber", Label: "Amber", Title: "Further checking recommended",
		Text:    "Some aspects of this situation deserve further investigation. Before proceeding, take time to independently verify who you are dealing with.",
		Actions: []string{"nomoney", "talk", "scamwatch"}},
	{Key: "green", Label: "Green", Title: "No major warning signs identified",
		Text:    "Your answers have not identified major warning signs, but this does not guarantee the situation is legitimate. Continue to be cautious and independently verify any request involving money or personal information.",
		Actions: []string{"talk"}},
}

// scamVerify is the checklist of ways to check independently.
var scamVerify = []string{
	"Find the organisation's phone number or website yourself, from a statement, the back of your card or its official app, and contact it that way. Don't use a number or link you were given.",
	"If a person you know is asking by message, call them on the number you already have for them.",
	"If it's an invoice or a change of bank details, phone the business on a number you've used before and confirm it before you pay.",
	"If it's an investment, look for the name on Moneysmart's investor alert list and check the adviser on the financial advisers register. Not being on the alert list isn't proof it's genuine.",
	"Take your time. A genuine request will still be there tomorrow.",
	"Talk it over with someone you trust who isn't involved.",
}

// The training.

// scamTactic is a way scammers win trust (module 1).
type scamTactic struct {
	Title   string `json:"title"`
	Text    string `json:"text"`
	Example string `json:"example"`
}

var scamTactics = []scamTactic{
	{"Urgency and pressure",
		"They say you must act today, or within the hour. Rushing leaves you no time to think it through or ask anyone.",
		"A text says your account will be locked in 30 minutes unless you tap a link."},
	{"Fear of losing money",
		"They tell you your money is in danger and that only they can protect it.",
		"A caller says someone is taking money from your account right now, and you must move your savings to keep them safe."},
	{"Promises of easy financial gains",
		"They offer high returns with little or no risk, often with a deadline to get in.",
		"An advertisement says you can double your money in three months, guaranteed."},
	{"Personal relationships",
		"They build a friendship or a romance over weeks or months before money is mentioned, or they pretend to be someone in your family.",
		"A message from a number you don't know says: \"Hi Mum, I dropped my phone and this is my new number. Can you pay a bill for me today?\""},
	{"Impersonating trusted organisations",
		"They copy the names, logos and even the phone numbers of banks, government agencies, delivery companies and well-known businesses.",
		"A text arrives in the same thread as real messages from your bank, because the sender's name has been faked."},
	{"Professional-looking websites and advertisements",
		"A polished website, an app, glowing testimonials and an account page with a rising balance cost a scammer very little to make.",
		"An investment site shows your balance growing every day, until you try to take the money out."},
}

// scamType is a common scam (module 2).
type scamType struct {
	Title string   `json:"title"`
	How   string   `json:"how"`
	Signs []string `json:"signs"`
}

var scamTypes = []scamType{
	{"Fake investment opportunities",
		"You're shown an investment that looks professional, often with documents, a website and a helpful contact person. Small early payouts may be made to win your trust before you're asked for much more.",
		[]string{"Returns that are high, guaranteed or both", "Pressure to decide quickly or \"before the offer closes\"", "Contact that began with a call, message or advertisement you didn't ask for", "Trouble getting your money out"}},
	{"Cryptocurrency investment scams",
		"You're coached to buy cryptocurrency and send it to a trading platform or wallet the scammer controls. The platform shows profits that don't exist. Once sent, cryptocurrency is very hard to get back.",
		[]string{"Someone you've never met in person is guiding your trades", "You're asked to pay a fee or tax before you can withdraw", "You're told to lie to your bank about what a payment is for"}},
	{"Bank impersonation",
		"A call or text that appears to come from your bank says there's a problem with your account. You're asked to tap a link, read out a code, or move your money to a \"safe account\".",
		[]string{"You're asked for a password, PIN or one-time code", "You're told to move money to protect it", "You're told not to hang up or not to visit a branch"}},
	{"Fake government communications",
		"A message claiming to be from the tax office, Medicare, myGov, Centrelink or the police says you owe money, are owed a refund or must confirm your details.",
		[]string{"A link in a text or email to sign in", "Threats of arrest, fines or cancelled payments", "A request to pay with gift cards, cryptocurrency or a transfer to a personal account"}},
	{"Romance and relationship scams",
		"Someone you meet online becomes close to you over time. They can never meet or video call properly. Eventually there's an emergency, a travel cost or an investment they want to help you with.",
		[]string{"Strong feelings declared very early", "Reasons they can't meet in person", "Any request for money, gift cards or cryptocurrency", "Being asked to keep the relationship private"}},
	{"Fake invoices and changed bank details",
		"An email that looks like it's from a business you deal with, such as a builder, a solicitor or a supplier, says its bank details have changed, or sends an invoice with the scammer's account on it.",
		[]string{"New bank details sent by email", "An invoice you weren't expecting", "An email address that's slightly different from the usual one"}},
	{"Remote-access and technical-support scams",
		"A caller or a pop-up says your computer, internet or account has a problem. You're asked to install a program so they can fix it, which lets them see your screen and control your device.",
		[]string{"A call about a problem you didn't report", "A request to install software or read out a code on your screen", "A request to log in to your banking while they are connected"}},
	{"AI-generated impersonations and deepfake videos",
		"Software can now copy a person's face and voice. Scammers use it to make videos of well-known people appearing to promote an investment, or calls that sound like someone in your family asking for help.",
		[]string{"A well-known person promoting an investment in an online ad", "A voice or video call asking for money urgently", "The caller can't answer a question only the real person would know"}},
}

// scamChoice is one answer to a scenario, with what's shown when it's
// picked.
type scamChoice struct {
	Text  string `json:"t"`
	Right bool   `json:"right,omitempty"`
	Why   string `json:"why"`
}

// scamScenario is a situation to decide on (module 3). The first three are
// from Rob's brief.
type scamScenario struct {
	ID    string       `json:"id"`
	Title string       `json:"title"`
	Story string       `json:"story"`
	Ask   string       `json:"ask"`
	Opts  []scamChoice `json:"o"`
}

var scamScenarios = []scamScenario{
	{ID: "c1", Title: "A text from your bank",
		Story: "You receive a text message claiming to be from your bank. It says suspicious activity has been detected and asks you to click a link immediately.",
		Ask:   "What would you do?",
		Opts: []scamChoice{
			{Text: "Click the link to investigate.", Why: "The link may lead to a copy of your bank's website that collects your login details. Banks don't ask you to sign in through a link in a text."},
			{Text: "Reply to the message.", Why: "Replying tells the sender your number is in use, and the reply goes to them, not your bank."},
			{Text: "Open your banking app independently or call the bank using its official number.", Right: true, Why: "Going to the bank yourself, through its app or the number on your card, means you know who you're talking to. If there's a real problem, the bank will tell you there."},
		}},
	{ID: "c2", Title: "A guaranteed 15% a year",
		Story: "You see an online advertisement featuring a well-known Australian promoting an investment offering guaranteed returns of 15% annually. The website looks professional and includes positive testimonials.",
		Ask:   "What would you do?",
		Opts: []scamChoice{
			{Text: "Invest a small amount first to see whether it's real.", Why: "A small first deposit is often paid back with a \"profit\" to win your trust, so that you send much more. It also hands over your personal details."},
			{Text: "Ask the website's support chat for proof that it's genuine.", Why: "The people who built the site also run its chat. They'll tell you whatever keeps you interested."},
			{Text: "Not invest: a guaranteed high return and a celebrity in an ad are both warning signs.", Right: true, Why: "No one can guarantee a high return, and well-known people's faces are often used in ads without their knowledge, including in faked videos. A professional website and testimonials are easy to make."},
		}},
	{ID: "c3", Title: "Move your savings to a safe account",
		Story: "Someone claiming to be from your bank calls and says your money is at risk. They instruct you to transfer your savings to a new account for safekeeping.",
		Ask:   "What should you do?",
		Opts: []scamChoice{
			{Text: "Transfer the money straight away, since it's at risk.", Why: "A bank will never ask you to move money to another account to keep it safe. The \"safe account\" belongs to the scammer."},
			{Text: "Hang up, then call your bank on the number on your card.", Right: true, Why: "Hanging up costs you nothing. If the call was genuine, the bank will confirm it when you ring back on a number you found yourself."},
			{Text: "Ask the caller for their name and staff number to check they're real.", Why: "A scammer will happily give a name and a staff number. Caller ID can be faked too, so nothing the caller says can prove who they are."},
		}},
	{ID: "c4", Title: "The builder's new bank details",
		Story: "You're about to pay a large invoice to your builder. An email arrives, looking just like their earlier ones, saying they've changed banks and giving new account details.",
		Ask:   "What would you do?",
		Opts: []scamChoice{
			{Text: "Pay to the new details. The email looks the same as the others.", Why: "Scammers break into email accounts or copy them closely, then send new bank details just before a payment is due."},
			{Text: "Reply to the email to ask whether the change is genuine.", Why: "If a scammer controls or is copying that email account, your reply goes to them, and they'll say yes."},
			{Text: "Phone the builder on the number you've always used and confirm the details before paying.", Right: true, Why: "A quick call on a number you already trust is the surest way to confirm a change of bank details."},
		}},
	{ID: "c5", Title: "A friend you've never met",
		Story: "For three months you've been messaging someone you met online. They're warm and attentive, but a video call has never worked out. Now they say they're stuck overseas and need $3,000 for medical bills, and ask you to keep it between the two of you.",
		Ask:   "What would you do?",
		Opts: []scamChoice{
			{Text: "Send the money. You've known them for months.", Why: "Building trust over months is how this kind of scam works. Requests usually grow after the first payment."},
			{Text: "Send a smaller amount to help a little.", Why: "Any payment shows that asking works, and more requests tend to follow."},
			{Text: "Not send money, and talk it over with someone you trust.", Right: true, Why: "Someone you've never met in person asking for money, and asking you to keep it secret, are two strong warning signs. Feeling close to them doesn't make this your fault: these scams are designed by people who do it for a living."},
		}},
	{ID: "c6", Title: "A call about your computer",
		Story: "A caller says they're from your internet provider and that your computer has been infected. They ask you to install a program so they can fix it.",
		Ask:   "What would you do?",
		Opts: []scamChoice{
			{Text: "Install it. They knew which provider you're with.", Why: "Guessing a large provider is easy. The program would let them see your screen and control your computer, including your banking."},
			{Text: "Hang up. If you're worried, call your provider on the number on your bill.", Right: true, Why: "Genuine companies don't call out of the blue to ask for access to your device."},
			{Text: "Let them connect, but watch carefully what they do.", Why: "Once they're connected they can blank your screen or move faster than you can follow."},
		}},
	{ID: "c7", Title: "A voice you know",
		Story: "You get a phone call. It sounds just like your grandson. He says he's been in an accident, needs money sent right now, and asks you not to tell his parents.",
		Ask:   "What would you do?",
		Opts: []scamChoice{
			{Text: "Send the money. It's his voice.", Why: "Software can copy a voice from a short recording, such as a video posted online. Sounding right is no longer proof."},
			{Text: "Hang up and call him, or his parents, on the number you already have.", Right: true, Why: "Calling back on a number you already have is the quickest way to know. Some families agree on a question or word that only they would know."},
			{Text: "Keep him on the line and ask for the account details.", Why: "Staying on the call keeps the pressure on you. Urgency and secrecy are the warning signs here, whoever it sounds like."},
		}},
}

// scamHabit is one of Rob's five habits (module 4), in his words.
type scamHabit struct {
	Title string `json:"title"`
	Text  string `json:"text"`
}

var scamHabits = []scamHabit{
	{"Slow down", "Never allow someone to pressure you into making an immediate financial decision."},
	{"Independently verify", "Contact organisations using independently obtained contact details."},
	{"Protect your information", "Never share passwords, security codes or sensitive information with unexpected contacts."},
	{"Get a second opinion", "Speak with a trusted person before making an unusual financial decision."},
	{"Act quickly if something goes wrong", "Contact your bank and relevant authorities as soon as possible."},
}

// scamQuizQuestion is a question of the final quiz (module 5). Answer is the
// index of the right option.
type scamQuizQuestion struct {
	ID     string   `json:"id"`
	Q      string   `json:"q"`
	Opts   []string `json:"o"`
	Answer int      `json:"answer"`
	Why    string   `json:"why"`
}

var scamQuiz = []scamQuizQuestion{
	{ID: "z01", Q: "Someone contacts you and says you must act within the hour. What does the time pressure most likely tell you?",
		Opts:   []string{"It must be important", "It's a warning sign: slow down", "It's how banks normally work"},
		Answer: 1, Why: "Pressure to act fast is one of the most common signs of a scam. Genuine organisations give you time."},
	{ID: "z02", Q: "Your bank's name appears as the sender of a text with a link to \"verify your account\". What's the safest thing to do?",
		Opts:   []string{"Tap the link, since it shows the bank's name", "Reply and ask whether it's real", "Ignore the link and open your banking app yourself"},
		Answer: 2, Why: "Sender names can be faked. Go to your bank through its app or the number on your card."},
	{ID: "z03", Q: "Which of these would a genuine bank ask you to do?",
		Opts:   []string{"Read out the security code it just sent you", "Move your savings to a \"safe account\"", "Neither of these"},
		Answer: 2, Why: "A bank will never ask for your codes or ask you to move money to keep it safe."},
	{ID: "z04", Q: "An investment promises a guaranteed return well above what banks pay. What does that suggest?",
		Opts:   []string{"It's a warning sign", "It's a good opportunity if you get in early", "It's fine if the website looks professional"},
		Answer: 0, Why: "High and guaranteed don't go together. A professional website is easy to make."},
	{ID: "z05", Q: "A well-known Australian appears in an online video recommending an investment. What should you assume?",
		Opts:   []string{"They've checked it out, so it's safe", "The video may be faked or used without their knowledge", "It's fine if the video has many likes"},
		Answer: 1, Why: "Well-known faces and voices are often copied in scam advertisements."},
	{ID: "z06", Q: "A supplier emails to say its bank details have changed. What should you do before paying?",
		Opts:   []string{"Pay to the new details", "Reply to the email to confirm", "Phone the supplier on a number you already have"},
		Answer: 2, Why: "A reply to a scammer's email goes to the scammer. Confirm on a number you already trust."},
	{ID: "z07", Q: "Someone you met online, and have never met in person, asks for money. What is the safest response?",
		Opts:   []string{"Help if they've been kind to you", "Don't send money, and talk to someone you trust", "Send a small amount only"},
		Answer: 1, Why: "A request for money from someone you've only met online is a strong warning sign, however long you've been talking."},
	{ID: "z08", Q: "A caller asks you to install a program so they can fix a problem with your computer. What should you do?",
		Opts:   []string{"Install it if they sound professional", "Hang up", "Install it but stay on the line"},
		Answer: 1, Why: "Remote-access programs can give a stranger control of your device and your banking."},
	{ID: "z09", Q: "You realise you've sent money to a scammer. What should you do first?",
		Opts:   []string{"Contact your bank immediately", "Wait to see whether the money comes back", "Keep it to yourself"},
		Answer: 0, Why: "Acting fast gives your bank the best chance of stopping or tracing a payment. Then report it, and tell someone you trust."},
	{ID: "z10", Q: "Someone asks you to keep a financial arrangement secret from your family. What does that suggest?",
		Opts:   []string{"It's a normal part of private investing", "It's a warning sign", "They're protecting your privacy"},
		Answer: 1, Why: "Scammers ask for secrecy because the people close to you might spot what's happening."},
}

// scamCheckData is everything the check needs (and scam-bank.json holds, for
// the node tests).
func scamCheckData() map[string]any {
	return map[string]any{
		"questions":     scamQuestions,
		"signs":         scamSigns,
		"actions":       scamActions,
		"shared":        scamShared,
		"sharedDefault": scamSharedDefault,
		"levels":        scamLevels,
		"verify":        scamVerify,
		"services":      scamServices,
		"limits":        scamLimits,
	}
}

// scamTrainingData is everything the training needs.
func scamTrainingData() map[string]any {
	return map[string]any{
		"tactics":   scamTactics,
		"types":     scamTypes,
		"scenarios": scamScenarios,
		"habits":    scamHabits,
		"quiz":      scamQuiz,
		"services":  scamServices,
	}
}

// ScamHome is the front of the Scam Awareness Centre (GET /scams).
func (h *Handler) ScamHome(w http.ResponseWriter, r *http.Request) {
	h.render(w, r, "scam/index", "", PageData{
		Title: "Scam Awareness Centre",
		Extra: map[string]any{
			"Questions":  len(scamQuestions),
			"Scenarios":  len(scamScenarios),
			"Services":   scamServices,
			"Limits":     scamLimits,
			"Disclaimer": learnDisclaimer(),
		},
	})
}

// ScamCheck is "Am I being scammed?" (GET /scams/check).
func (h *Handler) ScamCheck(w http.ResponseWriter, r *http.Request) {
	data := scamCheckData()
	data["disclaimer"] = learnDisclaimer()
	h.render(w, r, "scam/check", "", PageData{
		Title: "Am I being scammed?",
		Extra: map[string]any{"Data": jsonForScript(data)},
	})
}

// ScamTraining is the Scam Smart training (GET /scams/training).
func (h *Handler) ScamTraining(w http.ResponseWriter, r *http.Request) {
	data := scamTrainingData()
	data["disclaimer"] = learnDisclaimer()
	h.render(w, r, "scam/training", "", PageData{
		Title: "Scam Smart training",
		Extra: map[string]any{"Data": jsonForScript(data)},
	})
}
