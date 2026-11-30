var webmainapp = 'https://streaming.tonytonychopper.com/';
function switch_play(v) {
    if (v == 0) { var url = webmainapp + "playback/f/uHQk1CqN/";} else {var url = webmainapp + "playback/v/uHQk1CqN/";}
    $('.reload').attr('onclick', 'switch_play(' + v + ')');
    $('div#video_player').html('<div class="embed-responsive embed-responsive-16by9"><iframe id="frame" name="player" allowfullscreen class="embed-responsive-item lazy" frameborder="0" scrolling="no" data-src="' + url + '"></iframe></div>');
}
function switch_playx(v) {
    if (v == 0) { var url = webmainapp + "playback/f/uHQk1CqN/";} else if (v == 9999999) {var url = webmainapp + "playback/e/uHQk1CqN/";} else if (v == 99999999) {var url = webmainapp + "playback/x/uHQk1CqN/";}else if (v == 999999999) {var url = webmainapp + "playback/y/uHQk1CqN/";} else if (v == 9999999999) {var url = webmainapp + "playback/z/uHQk1CqN/";} else {var url = webmainapp + "playback/v/0i4HauYIHD/";}
    $('.reload').attr('onclick', 'switch_play(' + v + ')');
    $('div#video_player').html('<div class="embed-responsive embed-responsive-16by9"><iframe id="frame" name="player" allowfullscreen class="embed-responsive-item" frameborder="0" scrolling="no" src="' + url + '"></iframe></div>');
}
window.switch_play(0);
