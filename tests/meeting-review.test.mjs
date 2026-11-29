import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewMeeting } from '../scripts/meeting-review.mjs';

test('only grounded comparisons enter the sheet', async()=>{
  const rows=[
    {text:'Mutual fund X has an expense ratio of 3.2, while mutual fund Y has a return of 29%.',role:'adviser',start:1100},
    {text:'Fund A and Fund B returned 5% and 7% respectively.',role:'client',start:4100},
    {text:'The answer is 3, and the next filter is 2. So it will be Rs. 100.',role:'adviser',start:8100},
    {text:'Acme reported revenue of five lakh.',role:'client',start:12000},
    {text:'The expense ratio decreased from 1.5% to 1.1%.',role:'adviser',start:14100},
  ];
  const review=await reviewMeeting(rows,'missing-test-model');
  assert.deepEqual(review.comparisons.map(row=>[row.name,row.value,row.line]),[
    ['Mutual fund X','3.2',1],['mutual fund Y','29%',1],['Fund A','5%',2],['Fund B','7%',2],
    ['Expense ratio','1.5%',5],['Expense ratio','1.1%',5],
  ]);
  assert.equal(review.comparisons[2].start,4100);
  assert.equal(review.sections.length,1);
});

test('nearby like measures compare while separate periods and orphan figures do not', async()=>{
  const rows=[
    {text:'Fund A returned 6% over three years.',start:0},
    {text:'Fund B returned 9% over five years.',start:5000},
    {text:'Say 1 for this option.',start:25000},
    {text:'Fund C returned 8% over five years.',start:29000},
  ];
  const review=await reviewMeeting(rows,'missing-test-model');
  assert.deepEqual(review.comparisons.map(row=>[row.name,row.value]),[['Fund B','9%'],['Fund C','8%']]);
});

test('a longer discussion gets ordered timed paragraphs', async()=>{
  const phrases=['The client is interested in mutual funds.','The adviser suggested fund screening filters.','Fund A and Fund B returned 5% and 7% respectively.','They discussed reviewing fund performance.',
    'They discussed retirement planning.','Retirement dates were discussed.','Retirement timelines were revisited.','The client asked to compare retirement timelines.'];
  const review=await reviewMeeting(phrases.map((text,i)=>({text,start:i*30000,end:i*30000+3000})),'missing-test-model');
  assert.equal(review.sections.length,2);
  assert.match(review.sections[0].summary,/fund/i);
  assert.match(review.sections[1].summary,/retirement/i);
  assert.ok(review.sections[0].end<review.sections[1].start);
});
