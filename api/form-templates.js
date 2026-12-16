/* Klora: the onboarding forms every new client fills in, as ordinary trainer forms (forms.js) so the
 * trainer can edit them: the Client Consultation Form, the Adult Pre-Exercise Screening System
 * (APSS V2, 2019) and the participation agreement. They are put in the library once, the first time
 * the server reads it (forms.js seedBuiltins); after that they are hers, to change, unpublish or
 * delete like any other.
 *
 * The screening's read-out (screening.js) does not read these ids: it reads what a field is marked
 * as (`flag` on a yes/no, `role` on a number, date or choice), so it keeps working on a question
 * she rewrites, and on one she adds.
 */

const h = (id, label, help) => ({ id, type: 'heading', label, ...(help ? { help } : {}) });
const short = (id, label, more) => ({ id, type: 'short', label, ...more });
const long = (id, label, more) => ({ id, type: 'long', label, ...more });
const num = (id, label, more) => ({ id, type: 'number', label, ...more });
const yesno = (id, label, more) => ({ id, type: 'yesno', label, ...more });
const agree = (id, label) => ({ id, type: 'agree', label, required: true });

export const AGREEMENT = [
  'The ‘Trainer’ means the Australian Registered Business individual fitness professional.',
  'The ‘Activity’ means the participation in personal/group strength, fitness and conditioning training, and general advice.',
  'I acknowledge that it is a condition of participating in this activity that I do so at my own risk. I accept all risks and thereby indemnify and release the Trainer, their agents, affiliates, employees, members, sponsors, promoters, and any person or body directly and indirectly associated with the Trainer, against all liability (including liability for their negligence and the negligence of others), claims, demands, and proceedings arising out of or connected with my participation, binding my successors, executors, personal representatives and assigns. I acknowledge that participating in this activity may involve a risk of serious injury or even death from various causes including over-exertion, dehydration, equipment failure, and accidents with equipment and surroundings. I recognise the difficulties associated with the Activity and attest I am physically fit to participate safely in the Activity and that a qualified medical practitioner has not advised me otherwise.',
  'I understand the demanding physical nature of this Activity. I am not aware of any medical condition, injury, or impairment that will be detrimental to my health if I participate in this Activity.',
  'In the event that I become aware of any medical condition, injury, or impairment that may be detrimental to my health if I participate in this Activity, my Trainer will be immediately informed.',
  'By continuing to participate in this activity, I accept the risks despite these conditions and am still, and will always be, under the terms of this agreement.'
].join('\n\n');

export const CONSULTATION = {
  builtin: 'consultation',
  title: 'Client consultation',
  description: 'A few questions about you, what you want from training and how you like to train, so your program fits you from day one.',
  fields: [
    h('h-about', 'About you'),
    // The app fills these and the date of birth in from the account (app form.dart accountPrefill).
    short('firstName', 'First name', { required: true }),
    short('lastName', 'Last name', { required: true }),
    { id: 'dob', type: 'date', label: 'Date of birth', required: true, role: 'dob' },
    { id: 'sex', type: 'choice', label: 'Sex', options: ['Female', 'Male', 'Other / prefer not to say'], role: 'sex' },
    short('email', 'E-mail'),
    short('phone', 'Phone'),
    h('h-emergency', 'Emergency contact', 'Who should we call if something happens during a session?'),
    short('emName', 'Their name', { required: true }),
    short('emPhone', 'Their phone', { required: true }),
    short('emRelationship', 'Relationship to you', { help: 'Partner, parent, friend…' }),
    h('h-goals', 'Your goals', 'There are no wrong answers. Write as much or as little as you like.'),
    long('improve', 'If you could change or improve one thing about your fitness, what would it be?'),
    long('where', 'Where specifically do you want to see the change?', { help: 'e.g. build muscle in my back, lose weight around my stomach' }),
    long('why', 'Why do you want these changes?'),
    short('when', 'When would you like to reach these goals by?'),
    short('feelNow', 'In 2–3 words, how do you feel right now?', { help: 'e.g. tired, stuck' }),
    short('feelWant', 'In 2–3 words, how do you want to feel?', { help: 'e.g. strong, confident' }),
    short('feelMissed', 'How do you think you’d feel if you didn’t reach your goals?'),
    long('habits', 'Have any habits led you to where you are now? Which ones?'),
    long('change', 'What do you think needs to change?', { help: 'New habits, routine, nutrition, exercise…' }),
    long('help', 'What do you most need help and guidance with?'),
    h('h-training', 'Training', 'So your trainer can plan around your week.'),
    num('daysPerWeek', 'How many days a week could you exercise?', { min: 0, max: 7 }),
    { id: 'days', type: 'multi', label: 'Which days?', options: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] },
    short('times', 'What times suit you?', { help: 'e.g. early mornings, after 5 pm' }),
    { id: 'length', type: 'choice', label: 'How long do you like to train for?', options: ['Under 30 min', '30–45 min', '45–60 min', 'Over 60 min'] },
    long('favourite', 'Favourite exercises?'),
    long('leastFavourite', 'Least favourite exercises?'),
    long('thinking', 'How long have you been thinking about starting? What’s been stopping you?'),
    long('pastCoach', 'Have you had a trainer or coach, or done a program before? What did you enjoy, and what was missing?'),
    long('ideal', 'What 2–3 things would your ideal session or long-term program have?'),
    long('other', 'Anything else your trainer should know or consider, aside from injuries or health?')
  ]
};

const clearance = (id, label, flagText) => yesno(id, label, { required: true, flag: 'clearance', flagText });
const risk = (id, label, flagText, more) => yesno(id, label, { flag: 'risk', flagText, ...more });

export const SCREENING = {
  builtin: 'screening',
  title: 'Pre-exercise screening',
  description: 'The standard Australian health check (APSS) every new client does. It finds anything that means you should see a doctor before you start.',
  fields: [
    h('h-stage1', 'Stage 1: health check', 'If you answer yes to any of these, please get the OK from your doctor or an allied health professional before you start.'),
    clearance('s1', 'Has your medical practitioner ever told you that you have a heart condition or have you ever suffered a stroke?', 'Heart condition or stroke'),
    clearance('s2', 'Do you ever experience unexplained pains or discomfort in your chest at rest or during physical activity/exercise?', 'Unexplained chest pain or discomfort'),
    clearance('s3', 'Do you ever feel faint, dizzy or lose balance during physical activity/exercise?', 'Faint, dizzy or loses balance during exercise'),
    clearance('s4', 'Have you had an asthma attack requiring immediate medical attention at any time over the last 12 months?', 'Asthma attack needing immediate medical attention (last 12 months)'),
    clearance('s5', 'If you have diabetes (type 1 or 2) have you had trouble controlling your blood sugar (glucose) in the last 3 months?', 'Trouble controlling blood sugar (last 3 months)'),
    clearance('s6', 'Do you have any other conditions that may require special consideration for you to exercise?', 'Other condition needing special consideration'),
    long('stage1Details', 'If you said yes to any of these, anything your trainer should know about it?'),
    h('h-activity', 'How active you are now', 'In a typical week, how many minutes in total do you exercise at each intensity?\n\nLight: your breathing barely changes, like an easy walk.\n\nModerate: you can still hold a conversation, like a brisk walk.\n\nVigorous: too puffed to chat, like running or hard intervals.'),
    num('minLight', 'Light exercise, total minutes a week', { min: 0, max: 5000, role: 'minLight' }),
    num('minModerate', 'Moderate exercise, total minutes a week', { min: 0, max: 5000, role: 'minModerate' }),
    num('minVigorous', 'Vigorous exercise, total minutes a week', { min: 0, max: 5000, role: 'minVigorous' }),
    h('h-health', 'Health details', 'Stage 2. Fill in what you know; anything you’re unsure of, you can go through with your trainer.'),
    num('weight', 'Weight (kg)', { min: 20, max: 400, role: 'weight' }),
    num('height', 'Height (cm)', { min: 80, max: 250, role: 'height' }),
    num('waist', 'Waist (cm)', { min: 30, max: 250, role: 'waist', help: 'Around your middle, at the belly button.' }),
    risk('family', 'Has anyone in your immediate family had heart disease (a heart attack or a stroke) before the age of 55?', 'Family history of heart disease before 55'),
    risk('smoking', 'Do you smoke cigarettes daily or weekly, or have you quit in the last 6 months?', 'Smokes, or quit in the last 6 months'),
    risk('bp', 'Have you been told you have high blood pressure?', 'High blood pressure'),
    num('systolic', 'Blood pressure, top number (mmHg), if known', { min: 50, max: 300, role: 'systolic' }),
    num('diastolic', 'Blood pressure, bottom number (mmHg), if known', { min: 30, max: 200, role: 'diastolic' }),
    yesno('bpMeds', 'Are you taking medication for your blood pressure?'),
    risk('cholesterol', 'Have you been told you have high cholesterol or blood lipids?', 'High cholesterol / blood lipids'),
    num('cholTotal', 'Total cholesterol (mmol/L), if known', { min: 0, max: 30, role: 'cholTotal' }),
    num('hdl', 'HDL (mmol/L), if known', { min: 0, max: 10, role: 'hdl' }),
    num('ldl', 'LDL (mmol/L), if known', { min: 0, max: 20, role: 'ldl' }),
    num('triglycerides', 'Triglycerides (mmol/L), if known', { min: 0, max: 50, role: 'triglycerides' }),
    yesno('cholMeds', 'Are you taking medication for your cholesterol?'),
    risk('glucose', 'Have you been told you have high blood sugar (glucose)?', 'High blood sugar'),
    num('fasting', 'Fasting blood glucose (mmol/L), if known', { min: 0, max: 40, role: 'glucose' }),
    yesno('glucoseMeds', 'Are you taking medication for your blood sugar?'),
    risk('medication', 'Do you take any other prescribed medication?', 'Takes prescribed medication'),
    long('medicationFor', 'If yes, what conditions is it for?'),
    risk('hospital', 'Have you spent time in hospital (day admissions too) in the last 12 months?', 'In hospital in the last 12 months'),
    long('hospitalFor', 'If yes, what for?'),
    risk('pregnancy', 'Are you pregnant, or have you given birth in the last 12 months?', 'Pregnant, or gave birth in the last 12 months'),
    risk('musculoskeletal', 'Do you have a diagnosed muscle, bone, tendon, ligament or joint problem that exercise could make worse?', 'Muscle, bone or joint problem made worse by exercise'),
    long('musculoskeletalWhat', 'If yes, what is it, and where?')
  ]
};

export const AGREEMENT_FORM = {
  builtin: 'agreement',
  title: 'Participation agreement',
  description: 'For participating in personal strength, fitness and conditioning training. Read it, tick and sign.',
  fields: [
    h('h-agreement', 'The agreement', AGREEMENT),
    agree('agreed', 'I have read this agreement, understand it, and accept it.'),
    agree('adult', 'I am 18 years or older.'),
    agree('accurate', 'To the best of my knowledge, everything I’ve told you in these forms is correct.'),
    short('signature', 'Signature: type your full name', { required: true })
  ]
};

/** The three, in the order a new client fills them in. */
export const BUILTIN_FORMS = [CONSULTATION, SCREENING, AGREEMENT_FORM];
