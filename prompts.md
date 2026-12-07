I want to demonstrate the eeg waves variation in a stall at a conference. The app should be engaging and not too big as in conference stall where I can demonstrate eeg waves spiking.
The eeg waves should be measured against a baseline. Have 20 seconds baseline interval to compute avg eeg signals for each of them - apha, beta etc.
The main app is a collection of apps & should start with a menu for each of the below apps.
1. Alpha bloom: To demonstrate alpha waves. Where as the visitor closes the eyes, the alpha power rises. Plot the graph relative to the visitor's own baseline. Have a visual indictor dont do the a lamp brightening or flower opening since those were your initial suggestions and you prompt the same to anyone else as well. Do something else.
2. Pressure test - Have 2 options 
    2.1. Metal mathematics - Have 3 questions where your doing an aritmetic computation in your mind with a countdown. show the waves and variations.
    2.2. Stroop test with countdown and buzzer. 
3.  Blink or jaw-clench to flap
    How it works: each blink or clench makes the character jump, so the visitor steers through gaps with their face. One caution if you build it: make your own game with the same mechanic (your own character, art and name) rather than copying Flappy Bird's look. That keeps you clear of trademark and copyright trouble
4.  Focus or relax level sets the height 
    How it works: the character rises as the visitor's focus (or calm) score goes up and sinks as it falls, so they have to hold a mental state to stay in the gap. 

I will be using frenzband, look at /Users/dayananda/projects/everbeat/prepsense to get the prepsense integration. The frontend can be electron or even anything else if it is a better fit than electron.

## 4 December 2026

What is the graph on the home page when running in sim mode? Which signal is it simulating - alpha, beta, gamma...
(screenshot attached)

What will this wave be in non simulated mode?

Add an X at the top right in the settings dialog to close it.

You add it to the top left it instead of the top right. Clicking on it does not close the modal

The app tries to connect automatically to the frenz band. Instead have a connect button in the header. The script run.sh aborts when the band connection does not work. Instead can you ensure the band connection runs in its own process. So we can try reconnecting again on error. Also plot the graph only when connected. The simulated mode should also have a mock connect only after which the graph plots

This is how I see the X in the modal. And clicking it does absolutely nothing. This should work like a cancel button. The modal closes correctly when I click the save button, but not the X.
(screenshot attached)

Can you have the X cancel button on all modals in the app

This is how the X appears. Fix this
(screenshot attached)

None of the apps should start baseline without band connection. Start 20 second baseline only if band connected

When the app is open, start it in maximized mode ie it occupies full screen

It is pretty easy to match the color in the strroop sprint since the colors match, I just have to match the color of the word and that of the button. How can I change this so that instead the user has to read out the color instead of pressing the button

The alpha bloom screen needs to back to menu option to abort
(screenshot attached)

I tried the neuron hop in simulated mode and blink mode. It does not work well with pressing b

In neuron hop in simulated blink mode, holding b should keep getting the spider to rise higher. Releasing it shoukd keep gradually lowering it

You have done a terrible job with UX. Once band is connected, it shouild be a disabled button saying Connected. Can you check such silly things you have done throughout the app
(screenshot attached)

Make sure the bands are disconnected when the app is quit or killed

Change baseline duration to 2 minutes instead of 20 seconds. Add a first app called EEG waves test. When the app is opened, start the baseline test. Once the test is over, plot the alpha, beta, gamma, theta and delta as separate graphs. with the baseline plotted as dotted line in eoch of them. Show relevant information in a clean UI/UX.

I want the EEG waves test to be a live graph viewer where the graphs are continuously plotted with live frenz streaming data. New data should get added to the end of the graph

Frenz band has signal strength . Also plot this as a single graph in EEG waves test

For the signal strength since the values are 0 & 1, plot LF, RF, OTEL and OTER in different colors slightly below one another so all 4 waves are seen all the time

Can you retain last 30 minute data on the timeline in eeg waves test. I should be able to scroll the window to see previous values

Remove this from the header
(screenshot attached)

To EEG Wave test. If no baseline is set, start the baseline window. After that, show the baseline in the graphs as a dotted line. Also show the actual values outside the graph as shown in the attached image. Signal strength has only two values 0 & 1. In simulation mode, looks like signal strength is coming as 0.5 sometimes. Output only 1 & 0.
(screenshot attached)

I restarted, refreshed and check. EEG wave test happily starts without baseline capture. Fix it for good, PLEASE!
